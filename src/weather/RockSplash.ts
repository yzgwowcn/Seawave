import * as THREE from 'three';
import { EnvironmentState, kelvinToTint } from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import {
  COASTAL_ROCKS,
  getSeabedHeightCPU,
  smoothstepCPU,
} from '../ocean/CoastLayout';
import {
  ContourCandidatePoint,
  RockDistanceField,
} from '../ocean/RockDistanceField';
import {
  CoastFrame,
  CoastSyntheticPulse,
  WaveFrame,
} from '../ocean/CoastalInteraction';

const ROCK_SPLASH_VERT = /* glsl */ `
  attribute vec3 aPos;
  attribute vec4 aState; // x = size, y = alpha, z = isMist (0=droplet, 1=mist), w = ageFrac

  uniform vec3 uCameraPos;
  uniform float uDebugEvents;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vIsMist;
  varying float vAgeFrac;

  void main() {
    vUv = uv;
    vAlpha = aState.y;
    vIsMist = aState.z;
    vAgeFrac = aState.w;

    if (aState.y < 0.004 || aState.x <= 0.001) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    vec3 toCam = normalize(uCameraPos - aPos);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
    vec3 up = cross(toCam, right);

    float s = aState.x * (uDebugEvents > 0.5 ? 1.55 : 1.0);
    float aspectX = mix(0.85, 1.35, aState.z);
    float aspectY = mix(1.18, 0.85, aState.z);
    vec3 worldPos = aPos + right * (position.x * s * aspectX) + up * (position.y * s * aspectY);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const ROCK_SPLASH_FRAG = /* glsl */ `
  uniform vec3 uColorTempTint;
  uniform float uSunIntensity;
  uniform float uCloudCoverage;
  uniform float uLightningFlash;
  uniform float uDebugEvents;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vIsMist;
  varying float vAgeFrac;

  void main() {
    if (vAlpha < 0.004) discard;
    vec2 p = vUv * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;

    if (uDebugEvents > 0.5) {
      // Debug View 43: bright birth->decay color ramp (fresh=red/orange -> mid=yellow -> old=cyan)
      vec3 dbgCol = mix(vec3(1.0, 0.20, 0.10), vec3(1.0, 0.92, 0.15), smoothstep(0.0, 0.45, vAgeFrac));
      dbgCol = mix(dbgCol, vec3(0.12, 0.85, 1.0), smoothstep(0.45, 1.0, vAgeFrac));
      float disc = 1.0 - smoothstep(0.55, 1.0, r2);
      gl_FragColor = vec4(dbgCol, clamp(disc * 0.92, 0.0, 1.0));
      return;
    }

    // Crisp water droplets vs soft translucent sea mist
    float dropCore = pow(max(0.0, 1.0 - r2), 1.8) * (1.0 - vIsMist);
    float mistPuff = pow(max(0.0, 1.0 - r2), 3.1) * vIsMist;
    float shape = dropCore * 0.92 + mistPuff * 0.62;
    float alpha = shape * vAlpha;
    if (alpha < 0.004) discard;

    float daylight = mix(0.86, 0.36, smoothstep(0.35, 0.95, uCloudCoverage));
    vec3 dropCol = vec3(0.84, 0.90, 0.93) * daylight * (0.58 + 0.48 * clamp(uSunIntensity, 0.2, 1.5)) * uColorTempTint;
    vec3 mistCol = vec3(0.72, 0.80, 0.85) * daylight * (0.55 + 0.42 * clamp(uSunIntensity, 0.2, 1.5)) * uColorTempTint;
    vec3 col = mix(dropCol, mistCol, vIsMist);
    col += vec3(0.70, 0.84, 1.0) * uLightningFlash * 1.1;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.88));
  }
`;

export interface RockSplashTelemetry {
  frameId: number;
  time: number;
  bornThisFrame: number;
  recycledThisFrame: number;
  aliveCount: number;
  capacity: number;
  peakSegmentImpact: number;
  peakSegmentEta: number;
  triggeredSegmentsThisFrame: number;
  totalBorn: number;
  totalRecycled: number;
}

interface CandidateSegment {
  x: number;
  z: number;
  nx: number;
  nz: number;
  rockIndex: number;
  prevEta: number;
  hasPrevEta: boolean;
  armed: boolean;
  cooldown: number;
}

interface ParticleSlot {
  alive: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  isMist: number;
  seed: number;
  segmentIndex: number;
}

function evalWaveHeightAndVelCPU(
  x: number,
  z: number,
  time: number,
  wave: WaveFrame,
  state: Readonly<EnvironmentState>
): { eta: number; ux: number; uz: number } {
  if (!wave.enableMacroWave) {
    const wx = Math.sin(state.windDirection) * state.windSpeed * 0.052;
    const wz = Math.cos(state.windDirection) * state.windSpeed * 0.052;
    return { eta: 0, ux: wx, uz: wz };
  }

  const seabedY = getSeabedHeightCPU(x, z);
  const restDepth = Math.max(0, -seabedY);
  const shoreDamp = smoothstepCPU(0, 1.45, restDepth);
  const shoalingBoost =
    1.0 +
    0.30 *
      smoothstepCPU(0.25, 1.35, restDepth) *
      (1.0 - smoothstepCPU(1.8, 7.5, restDepth));

  const camDist = Math.hypot(x - wave.cameraPos.x, z - wave.cameraPos.z);
  const distFadeHigh = 1.0 / (1.0 + Math.pow(camDist / 260.0, 1.35));
  const distFadeAll = 1.0 - smoothstepCPU(950.0, 3350.0, camDist);

  // Wave group envelope
  let waveGroup = 1.0;
  if (wave.waveGroupStrength >= 0.01 && wave.wavesA.length >= 3) {
    const gs = Math.max(0.35, wave.waveGroupScale);
    const dAx = wave.wavesA[0].x;
    const dAz = wave.wavesA[0].y;
    const dBx = wave.wavesA[2].x;
    const dBz = wave.wavesA[2].y;
    const g1 =
      0.5 +
      0.5 *
        Math.sin(
          (x * dAx + z * dAz) * (0.092 * gs) -
            time * 0.34 +
            Math.sin((x * -dAz + z * dAx) * 0.038) * 1.8
        );
    const g2 =
      0.5 +
      0.5 * Math.sin((x * dBx + z * dBz) * (0.152 * gs) - time * 0.48 + 2.17);
    const pkt = smoothstepCPU(0.08, 0.92, g1 * 0.62 + g2 * 0.38);
    waveGroup =
      1.0 +
      (0.48 + (1.46 - 0.48) * pkt - 1.0) *
        Math.max(0, Math.min(1, wave.waveGroupStrength));
  }

  const useFft = wave.fftEnabled ? 1.0 : 0.0;
  const gerstnerGain = 1.0 + (0.78 - 1.0) * (useFft * wave.fftStrength);
  const horizGerstnerGain = 0.92 + (0.68 - 0.92) * (useFft * wave.fftStrength);
  const sharpK = Math.max(0, Math.min(1.15, wave.crestSharpness));
  const asymK = Math.max(0, Math.min(1.15, wave.waveAsymmetry));

  let dispY = 0;
  let velX = 0;
  let velZ = 0;

  const count = Math.min(wave.waveCount, wave.wavesA.length);
  for (let i = 0; i < count; i++) {
    const wA = wave.wavesA[i];
    const wB = wave.wavesB[i];
    const amp = wA.w;
    if (amp < 0.0005) continue;

    const dirX = wA.x;
    const dirZ = wA.y;
    const wavelength = Math.max(wA.z, 0.25);
    const steep = wB.x;
    const omega = wB.y;
    const phase0 = wB.z;
    const isSwell = wB.w;

    const scaleWeight = gerstnerGain + (1.0 - gerstnerGain) * isSwell;
    const horizWeight = horizGerstnerGain + (0.90 - horizGerstnerGain) * isSwell;
    const k = (Math.PI * 2) / wavelength;
    const grpMod =
      0.65 + 0.35 * waveGroup + (waveGroup - (0.65 + 0.35 * waveGroup)) * (isSwell * 0.8 + 0.2);
    const waveDistFade = (distFadeHigh + (1.0 - distFadeHigh) * isSwell) * distFadeAll;

    const effAmp = amp * scaleWeight * shoreDamp * waveDistFade * grpMod;
    const effSteep = Math.min(
      0.42,
      Math.max(0, steep * horizWeight * shoalingBoost * waveDistFade * (0.82 + 0.18 * grpMod))
    );

    const phase = (dirX * x + dirZ * z) * k - omega * time + phase0;
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    const s2 = Math.sin(2.0 * phase - 0.65);

    const stokesCoeff = 0.20 * sharpK * Math.min(effSteep * 1.35, 0.48);
    const asymCoeff = 0.12 * asymK * Math.min(effSteep * 1.35, 0.48);

    dispY += effAmp * (s + stokesCoeff * (c * c - 0.5) + asymCoeff * s2);

    // d/dt ( (effSteep/k) * cos(k.x - omega*t + p0) ) = (effSteep * omega / k) * sin(phase)
    const speedH = (effSteep * omega) / Math.max(k, 0.001);
    velX += dirX * speedH * s;
    velZ += dirZ * speedH * s;
  }

  // Swash elevation & velocity
  const swashZone = 1.0 - smoothstepCPU(0, 3.2, restDepth);
  if (swashZone > 0.001) {
    const swashPhase = time * 0.78 + Math.sin(x * 0.19) * 1.4;
    dispY += (Math.sin(swashPhase) * 0.5 + 0.5) * 0.075 * swashZone;
    velZ += Math.cos(swashPhase) * 0.55 * swashZone;
  }

  const windX = Math.sin(state.windDirection) * state.windSpeed * 0.052;
  const windZ = Math.cos(state.windDirection) * state.windSpeed * 0.052;

  return { eta: dispY, ux: velX + windX, uz: velZ + windZ };
}

/**
 * Impact-Triggered Coastal Rock Splash & Droplet System (Section 9.3).
 * - Replaces V4.1.1's cyclic rock-rim mist with ballistic droplets + fine mist spawned
 *   ONLY when a wave impact crosses threshold on a rising edge along actual rock contours.
 * - Zero GPU readback in main loop; deterministic seeded RNG; strict 0-birth in calm/rain-only water.
 */
export class RockSplash {
  public readonly mesh: THREE.Mesh;

  private readonly material: THREE.ShaderMaterial;
  private readonly colorTint = new THREE.Color();

  private sdf: RockDistanceField;
  private capacity: number;
  private slots: ParticleSlot[] = [];
  private nextSlotCursor = 0;
  private segments: CandidateSegment[] = [];

  private posAttr!: THREE.InstancedBufferAttribute;
  private stateAttr!: THREE.InstancedBufferAttribute;
  private posArray!: Float32Array;
  private stateArray!: Float32Array;

  private rngState = 4201;
  private lastFrameId = -1;
  private totalBorn = 0;
  private totalRecycled = 0;
  private syntheticPulse: CoastSyntheticPulse | null = null;

  private lastTelemetry: RockSplashTelemetry = {
    frameId: -1,
    time: 0,
    bornThisFrame: 0,
    recycledThisFrame: 0,
    aliveCount: 0,
    capacity: 0,
    peakSegmentImpact: 0,
    peakSegmentEta: 0,
    triggeredSegmentsThisFrame: 0,
    totalBorn: 0,
    totalRecycled: 0,
  };

  constructor(profile: QualityProfile, sdf: RockDistanceField, seed = 4201) {
    this.sdf = sdf;
    this.capacity = profile.rockSplashCount;
    this.rngState = seed >>> 0;

    this.material = new THREE.ShaderMaterial({
      vertexShader: ROCK_SPLASH_VERT,
      fragmentShader: ROCK_SPLASH_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        uCameraPos: { value: new THREE.Vector3() },
        uColorTempTint: { value: new THREE.Color(1, 1, 1) },
        uSunIntensity: { value: 1.4 },
        uCloudCoverage: { value: 0.25 },
        uLightningFlash: { value: 0 },
        uDebugEvents: { value: 0 },
      },
    });

    this.mesh = new THREE.Mesh(
      this.allocateGeometry(this.capacity),
      this.material
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;

    this.rebuildSegmentsFromSdf();
  }

  private nextRand(): number {
    let a = (this.rngState + 0x6d2b79f5) | 0;
    this.rngState = a >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public setSeed(seed: number): void {
    this.rngState = seed >>> 0;
  }

  public setSyntheticPulse(pulse: CoastSyntheticPulse | null): void {
    this.syntheticPulse = pulse;
  }

  public get telemetry(): RockSplashTelemetry {
    return { ...this.lastTelemetry };
  }

  private allocateGeometry(capacity: number): THREE.InstancedBufferGeometry {
    this.capacity = Math.max(0, capacity);
    this.slots = [];
    for (let i = 0; i < this.capacity; i++) {
      this.slots.push({
        alive: false,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.5,
        size: 0.1,
        isMist: 0,
        seed: i,
        segmentIndex: -1,
      });
    }
    this.nextSlotCursor = 0;

    const count = Math.max(1, this.capacity);
    this.posArray = new Float32Array(count * 3);
    this.stateArray = new Float32Array(count * 4);

    const base = new THREE.PlaneGeometry(1, 1);
    const inst = new THREE.InstancedBufferGeometry();
    inst.index = base.index;
    inst.attributes.position = base.attributes.position;
    inst.attributes.uv = base.attributes.uv;
    inst.instanceCount = this.capacity;

    this.posAttr = new THREE.InstancedBufferAttribute(this.posArray, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.stateAttr = new THREE.InstancedBufferAttribute(this.stateArray, 4);
    this.stateAttr.setUsage(THREE.DynamicDrawUsage);

    inst.setAttribute('aPos', this.posAttr);
    inst.setAttribute('aState', this.stateAttr);
    base.dispose();
    return inst;
  }

  private rebuildSegmentsFromSdf(): void {
    // Select ~48 well-spaced candidate perimeter points around the 4 rocks near waterline [-0.15, +0.25] m
    const raw = this.sdf.contourCandidates;
    const nearWater: ContourCandidatePoint[] = raw.filter(
      (c) => c.y >= -0.15 && c.y <= 0.25
    );
    const pool = nearWater.length >= 16 ? nearWater : raw;

    this.segments = [];
    const targetCount = 48;
    const stride = Math.max(1, Math.floor(pool.length / targetCount));
    for (let i = 0; i < pool.length && this.segments.length < targetCount; i += stride) {
      const c = pool[i];
      // Offset 12 cm to the water side along outward normal so segment queries valid water!
      this.segments.push({
        x: c.x + c.nx * 0.12,
        z: c.z + c.nz * 0.12,
        nx: c.nx,
        nz: c.nz,
        rockIndex: c.rockIndex,
        prevEta: 0,
        hasPrevEta: false,
        armed: true,
        cooldown: 0,
      });
    }

    // Fallback if SDF had sparse candidates: sample around rock perimeters
    if (this.segments.length === 0) {
      for (let rIdx = 0; rIdx < COASTAL_ROCKS.length; rIdx++) {
        const r = COASTAL_ROCKS[rIdx];
        for (let a = 0; a < 12; a++) {
          const ang = (a / 12) * Math.PI * 2;
          const nx = Math.cos(ang);
          const nz = Math.sin(ang);
          this.segments.push({
            x: r.x + nx * (r.radius * 0.95),
            z: r.z + nz * (r.radius * 0.95),
            nx,
            nz,
            rockIndex: rIdx,
            prevEta: 0,
            hasPrevEta: false,
            armed: true,
            cooldown: 0,
          });
        }
      }
    }
  }

  public reset(seed?: number): void {
    if (seed !== undefined) {
      this.rngState = seed >>> 0;
    }
    for (const s of this.slots) {
      s.alive = false;
    }
    this.stateArray.fill(0);
    this.stateAttr.needsUpdate = true;
    for (const seg of this.segments) {
      seg.hasPrevEta = false;
      seg.armed = true;
      seg.cooldown = 0;
    }
    this.lastFrameId = -1;
    this.totalBorn = 0;
    this.totalRecycled = 0;
    this.lastTelemetry.aliveCount = 0;
    this.lastTelemetry.bornThisFrame = 0;
    this.lastTelemetry.recycledThisFrame = 0;
  }

  public applyQuality(profile: QualityProfile, sdf: RockDistanceField): void {
    this.sdf = sdf;
    const oldGeo = this.mesh.geometry;
    this.mesh.geometry = this.allocateGeometry(profile.rockSplashCount);
    oldGeo.dispose();
    this.rebuildSegmentsFromSdf();
    this.reset();
  }

  private spawnCluster(
    seg: CandidateSegment,
    segIdx: number,
    eta: number,
    impact: number,
    state: Readonly<EnvironmentState>
  ): number {
    if (this.capacity === 0) return 0;
    const mult = Math.max(0, state.coastSplashMultiplier);
    if (mult <= 0.01) return 0;

    // 4 to 14 droplets + mist puffs per impact event depending on impact intensity
    const count = Math.max(
      2,
      Math.min(
        18,
        Math.round((4 + impact * 10) * mult * (0.5 + 0.5 * Math.min(1.5, state.sprayIntensity + 0.45)))
      )
    );
    const windX = Math.sin(state.windDirection) * state.windSpeed;
    const windZ = Math.cos(state.windDirection) * state.windSpeed;
    const tx = -seg.nz;
    const tz = seg.nx;

    let spawned = 0;
    for (let k = 0; k < count; k++) {
      // Find a free slot (ring cursor)
      let slotIdx = -1;
      for (let tries = 0; tries < this.capacity; tries++) {
        const idx = (this.nextSlotCursor + tries) % this.capacity;
        if (!this.slots[idx].alive) {
          slotIdx = idx;
          this.nextSlotCursor = (idx + 1) % this.capacity;
          break;
        }
      }
      if (slotIdx < 0) break;

      const slot = this.slots[slotIdx];
      const isMist = this.nextRand() > 0.62 ? 1 : 0;
      const jitterT = (this.nextRand() - 0.5) * 0.28;
      const jitterY = this.nextRand() * 0.14;

      const outSpeed = (0.45 + this.nextRand() * 1.45) * (0.65 + impact * 0.85);
      const tangSpeed = (this.nextRand() - 0.5) * 1.65;
      // Upward launch speed 1.2 - 4.5 m/s (Section 9.3)
      const upSpeed =
        (1.25 + this.nextRand() * 2.65) *
        (0.55 + impact * 0.72) *
        Math.min(1.35, 0.72 + state.waveHeight * 0.28) *
        Math.min(1.4, Math.sqrt(mult));

      slot.alive = true;
      slot.x = seg.x + seg.nx * 0.06 + tx * jitterT;
      slot.y = eta + 0.04 + jitterY;
      slot.z = seg.z + seg.nz * 0.06 + tz * jitterT;
      slot.vx = seg.nx * outSpeed + tx * tangSpeed + windX * (isMist ? 0.16 : 0.06);
      slot.vy = Math.min(4.8, upSpeed);
      slot.vz = seg.nz * outSpeed + tz * tangSpeed + windZ * (isMist ? 0.16 : 0.06);
      slot.age = 0;
      slot.life = isMist
        ? 0.45 + this.nextRand() * 0.65
        : 0.24 + this.nextRand() * 0.56;
      slot.size = isMist
        ? 0.24 + this.nextRand() * 0.34
        : 0.055 + this.nextRand() * 0.085;
      slot.isMist = isMist;
      slot.seed = this.nextRand();
      slot.segmentIndex = segIdx;
      spawned++;
    }
    return spawned;
  }

  public update(frame: CoastFrame): RockSplashTelemetry {
    const state = frame.state;
    const isDebugEvents = state.debugView === 43;
    this.mesh.visible =
      this.capacity > 0 && (state.enableCoastSplash || isDebugEvents);

    kelvinToTint(state.colorTemperature, this.colorTint);
    const u = this.material.uniforms;
    u.uCameraPos.value.copy(frame.cameraPos);
    u.uColorTempTint.value.copy(this.colorTint);
    u.uSunIntensity.value = state.sunIntensity;
    u.uCloudCoverage.value = state.cloudCoverage;
    u.uLightningFlash.value = state.lightningFlash;
    u.uDebugEvents.value = isDebugEvents ? 1.0 : 0.0;

    // Do not advance or emit when paused or repeating identical frame
    if (frame.dt <= 0 || frame.frameId === this.lastFrameId) {
      return this.telemetry;
    }
    this.lastFrameId = frame.frameId;

    const dt = Math.min(frame.dt, 0.08);
    let bornThisFrame = 0;
    let recycledThisFrame = 0;
    let peakImpact = 0;
    let peakEta = -1;
    let triggeredSegments = 0;

    const allowEmit =
      state.enableCoastSplash &&
      state.enableCoastContact &&
      !state.pauseFoamInjection &&
      state.coastSplashMultiplier > 0.01;

    // 1. Evaluate impact along actual rock contour segments (hysteresis + rising edge + cooldown)
    const triggerThresh = 0.32;
    const rearmThresh = 0.15;

    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i];
      if (seg.cooldown > 0) {
        seg.cooldown = Math.max(0, seg.cooldown - dt);
      }

      let eta: number;
      let ux: number;
      let uz: number;
      let rise: number;

      if (this.syntheticPulse && this.syntheticPulse.enabled) {
        eta = this.syntheticPulse.eta;
        ux = this.syntheticPulse.dirX * this.syntheticPulse.speed;
        uz = this.syntheticPulse.dirZ * this.syntheticPulse.speed;
        rise = this.syntheticPulse.rise;
      } else {
        const wSample = evalWaveHeightAndVelCPU(
          seg.x,
          seg.z,
          frame.time,
          frame.wave,
          state
        );
        eta = wSample.eta;
        ux = wSample.ux;
        uz = wSample.uz;
        rise = seg.hasPrevEta ? Math.max(0, (eta - seg.prevEta) / Math.max(dt, 0.004)) : 0;
      }

      const prevHas = seg.hasPrevEta;
      seg.prevEta = eta;
      seg.hasPrevEta = true;

      if (!prevHas) continue; // Cold start: never spawn on first frame!

      // Check rock still exists at height eta (if wave overtops low rock crown, SDF > 0.25 -> no wall hit!)
      const d = this.sdf.sampleDistanceCPU(seg.x, eta, seg.z);
      const seabedY = getSeabedHeightCPU(seg.x, seg.z);
      const waterDepth = eta - seabedY;
      if (waterDepth <= 0.02 || d < -0.02 || d > Math.max(0.28, state.coastImpactBandwidth * 1.15)) {
        seg.armed = true;
        continue;
      }

      const vIn = Math.max(0, -(ux * seg.nx + uz * seg.nz));
      const hit = smoothstepCPU(
        state.coastImpactThreshold,
        state.coastImpactThreshold + 1.10,
        vIn
      );
      const up = smoothstepCPU(0.03, 0.65, rise);
      const band = 1.0 - smoothstepCPU(0.0, Math.max(0.26, state.coastImpactBandwidth), Math.max(0, d));
      const impact = band * hit * (0.15 + 0.85 * up);

      if (impact > peakImpact) {
        peakImpact = impact;
        peakEta = eta;
      }

      if (impact <= rearmThresh) {
        seg.armed = true;
      } else if (
        allowEmit &&
        seg.armed &&
        seg.cooldown <= 0 &&
        impact >= triggerThresh &&
        rise > 0.04
      ) {
        seg.armed = false;
        seg.cooldown = 0.14 + this.nextRand() * 0.10;
        triggeredSegments++;
        bornThisFrame += this.spawnCluster(seg, i, eta, impact, state);
      }
    }

    // 2. Integrate ballistic droplets & wind-carried mist (gravity 9.81 m/s^2, drag, water/rock recycle)
    const windX = Math.sin(state.windDirection) * state.windSpeed;
    const windZ = Math.cos(state.windDirection) * state.windSpeed;
    let aliveCount = 0;

    for (let i = 0; i < this.capacity; i++) {
      const slot = this.slots[i];
      if (!slot.alive) {
        this.stateArray[i * 4 + 1] = 0;
        continue;
      }

      slot.age += dt;
      if (slot.age >= slot.life) {
        slot.alive = false;
        recycledThisFrame++;
        this.stateArray[i * 4 + 1] = 0;
        continue;
      }

      const drag = slot.isMist > 0.5 ? 2.4 : 0.75;
      const windPull = slot.isMist > 0.5 ? 0.35 : 0.08;
      const grav = slot.isMist > 0.5 ? 3.2 : 9.81;

      slot.vx += ((windX * windPull - slot.vx) * drag) * dt;
      slot.vz += ((windZ * windPull - slot.vz) * drag) * dt;
      slot.vy += (-grav - slot.vy * (drag * 0.35)) * dt;

      slot.x += slot.vx * dt;
      slot.y += slot.vy * dt;
      slot.z += slot.vz * dt;

      // Recycle if droplet falls back into water surface or re-enters solid rock
      const rockD = this.sdf.sampleDistanceCPU(slot.x, slot.y, slot.z);
      const waterFloor =
        this.syntheticPulse && this.syntheticPulse.enabled
          ? this.syntheticPulse.eta
          : -0.08;

      if ((slot.age > 0.08 && slot.y < waterFloor) || rockD < -0.04) {
        slot.alive = false;
        recycledThisFrame++;
        this.stateArray[i * 4 + 1] = 0;
        continue;
      }

      aliveCount++;
      const ageFrac = slot.age / Math.max(0.01, slot.life);
      const lifeFade =
        smoothstepCPU(0.0, 0.12, ageFrac) *
        (1.0 - smoothstepCPU(0.42, 1.0, ageFrac));
      const grow = slot.isMist > 0.5 ? 0.65 + ageFrac * 1.45 : 0.85 + ageFrac * 0.35;

      this.posArray[i * 3 + 0] = slot.x;
      this.posArray[i * 3 + 1] = slot.y;
      this.posArray[i * 3 + 2] = slot.z;

      this.stateArray[i * 4 + 0] = slot.size * grow;
      this.stateArray[i * 4 + 1] =
        lifeFade * (slot.isMist > 0.5 ? 0.24 : 0.62);
      this.stateArray[i * 4 + 2] = slot.isMist;
      this.stateArray[i * 4 + 3] = ageFrac;
    }

    this.posAttr.needsUpdate = true;
    this.stateAttr.needsUpdate = true;

    this.totalBorn += bornThisFrame;
    this.totalRecycled += recycledThisFrame;

    this.lastTelemetry = {
      frameId: frame.frameId,
      time: frame.time,
      bornThisFrame,
      recycledThisFrame,
      aliveCount,
      capacity: this.capacity,
      peakSegmentImpact: Number(peakImpact.toFixed(4)),
      peakSegmentEta: Number(peakEta.toFixed(4)),
      triggeredSegmentsThisFrame: triggeredSegments,
      totalBorn: this.totalBorn,
      totalRecycled: this.totalRecycled,
    };

    return this.telemetry;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
