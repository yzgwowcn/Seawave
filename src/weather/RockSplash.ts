import * as THREE from 'three';
import { EnvironmentState, kelvinToTint } from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import { smoothstepCPU } from '../ocean/CoastLayout';
import { RockDistanceField } from '../ocean/RockDistanceField';
import {
  CoastFrame,
  CoastSyntheticPulse,
  CoastalSegmentEventBatch,
  CoastalSegmentSample,
  MAX_COAST_EVENT_SEGMENTS,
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

    float s = aState.x * (uDebugEvents > 0.5 ? 1.55 : mix(.29,.81,aState.z));
    float aspectX = mix(0.85, 1.35, aState.z);
    float aspectY = mix(1.18, 0.85, aState.z);
    vec3 worldPos = aPos + right * (position.x * s * aspectX) + up * (position.y * s * aspectY);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const ROCK_SPLASH_FRAG = /* glsl */ `
  uniform vec3 uColorTempTint;
  uniform float uSunIntensity;
  uniform float uSunElevation;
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
    float shape = dropCore * 0.92 + mistPuff * 0.26;
    float alpha = shape * vAlpha;
    if (alpha < 0.004) discard;

    float daylight = mix(0.86, 0.36, smoothstep(0.35, 0.95, uCloudCoverage));
    vec3 dropCol = vec3(0.84, 0.90, 0.93) * daylight * (0.58 + 0.48 * clamp(uSunIntensity, 0.2, 1.5)) * uColorTempTint;
    vec3 mistCol = vec3(0.72, 0.80, 0.85) * daylight * (0.55 + 0.42 * clamp(uSunIntensity, 0.2, 1.5)) * uColorTempTint;
    vec3 col = mix(dropCol, mistCol, vIsMist);
    float warm = (1.-smoothstep(2.,16.,uSunElevation))*(1.-uCloudCoverage*.65);
    col *= mix(vec3(1.),vec3(1.18,.62,.29),warm*smoothstep(-5.,0.,uSunElevation));
    col *= mix(vec3(.03,.05,.08),vec3(1.),smoothstep(-8.,8.,uSunElevation));
    col += vec3(0.70, 0.84, 1.0) * uLightningFlash * 1.1;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.88));
  }
`;

/**
 * Structured per-segment impact/foam/splash telemetry record shared by
 * CoastalInteraction (GPU) and RockSplash (Section 3.1).
 */
export interface SegmentEventRecord {
  rockId: string;
  rockIndex: number;
  segmentId: number;
  stepId: number;
  batchStepId: number;
  simTime: number;
  pXZ: [number, number];
  eta: number;
  rise: number;
  impact: number;
  foamAdded: number;
  splashBorn: number;
  wetReach: number;
  uFlowX: number;
  uFlowZ: number;
  validWater: boolean;
  latencySteps: number;
}

export interface RockSplashTelemetry {
  frameId: number;
  simulationStepId: number;
  renderFrameId: number;
  time: number;
  bornThisFrame: number;
  recycledThisFrame: number;
  aliveCount: number;
  capacity: number;
  peakSegmentImpact: number;
  peakSegmentEta: number;
  peakSegmentRise: number;
  peakSegmentFoamAdded: number;
  triggeredSegmentsThisFrame: number;
  totalBorn: number;
  totalRecycled: number;
  eventBatchStepId: number;
  eventLatencySteps: number;
  p95LatencySteps: number;
  maxLatencySteps: number;
  droppedEvents: number;
  asyncReadbackActive: boolean;
}

interface SegmentTriggerState {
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

const MAX_EVENT_LOG_STEPS = 420;
const MAX_LATENCY_WINDOW = 240;

/**
 * Impact-Triggered Coastal Rock Splash & Droplet System (Seawave V4.2.1 — Section 3.1).
 * - Consumes the unified GPU coastal segment event summary (`CoastalSegmentEventBatch`)
 *   produced directly by `CoastalInteraction` on the exact same GPU surface/rise/impact/foam
 *   basis (including High-quality FFT cascades). Zero duplicate CPU wave estimator!
 * - Keeps independent strong-impact trigger threshold, hysteresis re-arm, and cooldown.
 * - Strict 0-birth in calm/rain-only/overtopped/paused water and strict immutability on dt <= 0.
 */
export class RockSplash {
  public readonly mesh: THREE.Mesh;

  private readonly material: THREE.ShaderMaterial;
  private readonly colorTint = new THREE.Color();

  private sdf: RockDistanceField;
  private capacity: number;
  private slots: ParticleSlot[] = [];
  private nextSlotCursor = 0;
  private segmentStates: SegmentTriggerState[] = [];

  private posAttr!: THREE.InstancedBufferAttribute;
  private stateAttr!: THREE.InstancedBufferAttribute;
  private posArray!: Float32Array;
  private stateArray!: Float32Array;

  private rngState = 4201;
  private lastSimStepId = -1;
  private lastConsumedBatchStepId = -1;
  private totalBorn = 0;
  private totalRecycled = 0;
  private syntheticPulse: CoastSyntheticPulse | null = null;

  private latencySamples: number[] = [];
  private maxLatencySteps = 0;
  private stepEventLog: SegmentEventRecord[][] = [];
  private latestStepRecords: SegmentEventRecord[] = [];

  private lastTelemetry: RockSplashTelemetry = {
    frameId: -1,
    simulationStepId: -1,
    renderFrameId: -1,
    time: 0,
    bornThisFrame: 0,
    recycledThisFrame: 0,
    aliveCount: 0,
    capacity: 0,
    peakSegmentImpact: 0,
    peakSegmentEta: 0,
    peakSegmentRise: 0,
    peakSegmentFoamAdded: 0,
    triggeredSegmentsThisFrame: 0,
    totalBorn: 0,
    totalRecycled: 0,
    eventBatchStepId: -1,
    eventLatencySteps: 0,
    p95LatencySteps: 0,
    maxLatencySteps: 0,
    droppedEvents: 0,
    asyncReadbackActive: false,
  };

  constructor(profile: QualityProfile, sdf: RockDistanceField, seed = 4201) {
    this.sdf = sdf;
    this.capacity = profile.rockSplashCount;
    this.rngState = seed >>> 0;

    for (let i = 0; i < MAX_COAST_EVENT_SEGMENTS; i++) {
      this.segmentStates.push({ armed: true, cooldown: 0 });
    }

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
        uSunElevation: { value: 19.5 },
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

  // Format only the records requested by diagnostics, never every live frame.
  private exportRecord(r: SegmentEventRecord): SegmentEventRecord {
    return {
      ...r,
      simTime: Number(r.simTime.toFixed(4)),
      pXZ: [Number(r.pXZ[0].toFixed(3)), Number(r.pXZ[1].toFixed(3))],
      eta: Number(r.eta.toFixed(4)),
      rise: Number(r.rise.toFixed(4)),
      impact: Number(r.impact.toFixed(4)),
      foamAdded: Number(r.foamAdded.toFixed(4)),
      wetReach: Number(r.wetReach.toFixed(4)),
      uFlowX: Number(r.uFlowX.toFixed(4)),
      uFlowZ: Number(r.uFlowZ.toFixed(4)),
    };
  }

  public getLatestSegmentRecords(): SegmentEventRecord[] {
    return this.latestStepRecords.map((r) => this.exportRecord(r));
  }

  public getSegmentEventLog(options?: {
    segmentId?: number;
    rockId?: string;
    maxSteps?: number;
  }): SegmentEventRecord[] {
    const sliceStart =
      options?.maxSteps && options.maxSteps > 0
        ? Math.max(0, this.stepEventLog.length - options.maxSteps)
        : 0;
    const out: SegmentEventRecord[] = [];
    for (let i = sliceStart; i < this.stepEventLog.length; i++) {
      const stepRecs = this.stepEventLog[i];
      for (const rec of stepRecs) {
        if (
          options?.segmentId !== undefined &&
          rec.segmentId !== options.segmentId
        ) {
          continue;
        }
        if (options?.rockId !== undefined && rec.rockId !== options.rockId) {
          continue;
        }
        out.push(this.exportRecord(rec));
      }
    }
    return out;
  }

  private computeP95Latency(): number {
    if (this.latencySamples.length === 0) return 0;
    const sorted = [...this.latencySamples].sort((a, b) => a - b);
    const idx = Math.min(
      sorted.length - 1,
      Math.floor((sorted.length - 1) * 0.95)
    );
    return sorted[idx];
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

  public reset(seed?: number): void {
    if (seed !== undefined) {
      this.rngState = seed >>> 0;
    }
    for (const s of this.slots) {
      s.alive = false;
    }
    this.stateArray.fill(0);
    this.stateAttr.needsUpdate = true;
    for (const st of this.segmentStates) {
      st.armed = true;
      st.cooldown = 0;
    }
    this.lastSimStepId = -1;
    this.lastConsumedBatchStepId = -1;
    this.totalBorn = 0;
    this.totalRecycled = 0;
    this.latencySamples = [];
    this.maxLatencySteps = 0;
    this.stepEventLog = [];
    this.latestStepRecords = [];
    this.lastTelemetry = {
      ...this.lastTelemetry,
      aliveCount: 0,
      bornThisFrame: 0,
      recycledThisFrame: 0,
      triggeredSegmentsThisFrame: 0,
      peakSegmentImpact: 0,
      peakSegmentEta: 0,
      peakSegmentRise: 0,
      peakSegmentFoamAdded: 0,
      totalBorn: 0,
      totalRecycled: 0,
      eventBatchStepId: -1,
      eventLatencySteps: 0,
      p95LatencySteps: 0,
      maxLatencySteps: 0,
      droppedEvents: 0,
    };
  }

  public applyQuality(profile: QualityProfile, sdf: RockDistanceField): void {
    this.sdf = sdf;
    const oldGeo = this.mesh.geometry;
    this.mesh.geometry = this.allocateGeometry(profile.rockSplashCount);
    oldGeo.dispose();
    this.reset();
  }

  private spawnCluster(
    sample: CoastalSegmentSample,
    state: Readonly<EnvironmentState>
  ): number {
    if (this.capacity === 0) return 0;
    const mult = Math.max(0, state.coastSplashMultiplier);
    if (mult <= 0.01) return 0;

    // 4 to 16 droplets + mist puffs per strong impact event
    const count = Math.max(
      2,
      Math.min(
        18,
        Math.round(
          (4 + sample.impact * 10) *
            mult *
            (0.5 + 0.5 * Math.min(1.5, state.sprayIntensity + 0.45))
        )
      )
    );
    const windX = Math.sin(state.windDirection) * state.windSpeed;
    const windZ = Math.cos(state.windDirection) * state.windSpeed;
    const tx = -sample.nz;
    const tz = sample.nx;

    let spawned = 0;
    for (let k = 0; k < count; k++) {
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

      const outSpeed = (0.45 + this.nextRand() * 1.45) * (0.65 + sample.impact * 0.85);
      const tangSpeed =
        (this.nextRand() - 0.5) * 1.45 +
        (sample.uFlowX * tx + sample.uFlowZ * tz) * 0.28;
      // Upward launch speed 1.2 - 4.5 m/s
      const upSpeed =
        (1.25 + this.nextRand() * 2.65) *
        (0.55 + sample.impact * 0.72) *
        Math.min(1.35, 0.72 + state.waveHeight * 0.28) *
        Math.min(1.4, Math.sqrt(mult));

      slot.alive = true;
      slot.x = sample.pXZ[0] + sample.nx * 0.10 + tx * jitterT;
      slot.y = sample.eta + 0.04 + jitterY;
      slot.z = sample.pXZ[1] + sample.nz * 0.10 + tz * jitterT;
      slot.vx =
        sample.nx * outSpeed + tx * tangSpeed + windX * (isMist ? 0.16 : 0.06);
      slot.vy = Math.min(4.8, upSpeed);
      slot.vz =
        sample.nz * outSpeed + tz * tangSpeed + windZ * (isMist ? 0.16 : 0.06);
      slot.age = 0;
      slot.life = isMist
        ? 0.45 + this.nextRand() * 0.65
        : 0.24 + this.nextRand() * 0.56;
      slot.size = isMist
        ? 0.24 + this.nextRand() * 0.34
        : 0.055 + this.nextRand() * 0.085;
      slot.isMist = isMist;
      slot.seed = this.nextRand();
      slot.segmentIndex = sample.segmentId;
      spawned++;
    }
    return spawned;
  }

  public update(
    frame: CoastFrame,
    eventBatch: CoastalSegmentEventBatch | null
  ): RockSplashTelemetry {
    const state = frame.state;
    const isDebugEvents = state.debugView === 43;
    this.mesh.visible =
      this.capacity > 0 && (state.enableCoastSplash || isDebugEvents);

    kelvinToTint(state.colorTemperature, this.colorTint);
    const u = this.material.uniforms;
    u.uCameraPos.value.copy(frame.cameraPos);
    u.uColorTempTint.value.copy(this.colorTint);
    u.uSunIntensity.value = state.sunIntensity;
    u.uSunElevation.value = state.sunElevation;
    u.uCloudCoverage.value = state.cloudCoverage;
    u.uLightningFlash.value = state.lightningFlash;
    u.uDebugEvents.value = isDebugEvents ? 1.0 : 0.0;

    // Strict Freeze-Frame Invariance (Section 3.2):
    // When dt <= 0 or simulationStepId has not advanced, NEVER mutate particles or trigger state!
    if (frame.dt <= 0 || frame.simulationStepId === this.lastSimStepId) {
      this.lastTelemetry.renderFrameId = frame.renderFrameId;
      return this.telemetry;
    }
    this.lastSimStepId = frame.simulationStepId;

    const dt = Math.min(frame.dt, 0.08);
    let bornThisFrame = 0;
    let recycledThisFrame = 0;
    let peakImpact = 0;
    let peakEta = -1;
    let peakRise = 0;
    let peakFoamAdded = 0;
    let triggeredSegments = 0;

    // Decrement segment cooldowns every simulation step
    for (let i = 0; i < this.segmentStates.length; i++) {
      if (this.segmentStates[i].cooldown > 0) {
        this.segmentStates[i].cooldown = Math.max(
          0,
          this.segmentStates[i].cooldown - dt
        );
      }
    }

    const allowEmit =
      state.enableCoastSplash &&
      state.enableCoastContact &&
      !state.pauseFoamInjection &&
      state.coastSplashMultiplier > 0.01;

    // Independent strong-impact trigger threshold & hysteresis on top of unified GPU impact basis
    const triggerThresh = 0.28;
    const rearmThresh = 0.14;

    let batchStepId = this.lastConsumedBatchStepId;
    let batchLatency = this.lastTelemetry.eventLatencySteps;
    let droppedEvents = this.lastTelemetry.droppedEvents;
    let asyncActive = this.lastTelemetry.asyncReadbackActive;

    if (eventBatch && eventBatch.stepId > this.lastConsumedBatchStepId) {
      this.lastConsumedBatchStepId = eventBatch.stepId;
      batchStepId = eventBatch.stepId;
      batchLatency = Math.max(0, frame.simulationStepId - eventBatch.stepId);
      droppedEvents = eventBatch.droppedEvents;
      asyncActive = eventBatch.asyncReadbackActive;

      this.latencySamples.push(batchLatency);
      if (this.latencySamples.length > MAX_LATENCY_WINDOW) {
        this.latencySamples.shift();
      }
      if (batchLatency > this.maxLatencySteps) {
        this.maxLatencySteps = batchLatency;
      }

      const stepRecords: SegmentEventRecord[] = new Array(
        eventBatch.segments.length
      );

      for (let i = 0; i < eventBatch.segments.length; i++) {
        const sample = eventBatch.segments[i];
        const segState =
          this.segmentStates[sample.segmentId] ??
          (this.segmentStates[sample.segmentId] = { armed: true, cooldown: 0 });

        let splashBorn = 0;

        if (!sample.validWater || sample.impact <= 0.0001) {
          segState.armed = true;
        } else {
          if (sample.impact > peakImpact) {
            peakImpact = sample.impact;
            peakEta = sample.eta;
          }
          if (sample.rise > peakRise) {
            peakRise = sample.rise;
          }
          if (sample.foamAdded > peakFoamAdded) {
            peakFoamAdded = sample.foamAdded;
          }

          if (sample.impact <= rearmThresh) {
            segState.armed = true;
          } else if (
            allowEmit &&
            segState.armed &&
            segState.cooldown <= 0 &&
            sample.impact >= triggerThresh &&
            sample.rise > 0.04
          ) {
            segState.armed = false;
            segState.cooldown = 0.14 + this.nextRand() * 0.10;
            triggeredSegments++;
            splashBorn = this.spawnCluster(sample, state);
            bornThisFrame += splashBorn;
          }
        }

        stepRecords[i] = {
          rockId: sample.rockId,
          rockIndex: sample.rockIndex,
          segmentId: sample.segmentId,
          stepId: frame.simulationStepId,
          batchStepId: eventBatch.stepId,
          simTime: eventBatch.simTime,
          pXZ: sample.pXZ,
          eta: sample.eta,
          rise: sample.rise,
          impact: sample.impact,
          foamAdded: sample.foamAdded,
          splashBorn,
          wetReach: sample.wetReach,
          uFlowX: sample.uFlowX,
          uFlowZ: sample.uFlowZ,
          validWater: sample.validWater,
          latencySteps: batchLatency,
        };
      }

      this.latestStepRecords = stepRecords;
      this.stepEventLog.push(stepRecords);
      if (this.stepEventLog.length > MAX_EVENT_LOG_STEPS) {
        this.stepEventLog.shift();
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

      slot.vx += (windX * windPull - slot.vx) * drag * dt;
      slot.vz += (windZ * windPull - slot.vz) * drag * dt;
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
      const grow =
        slot.isMist > 0.5 ? 0.65 + ageFrac * 1.45 : 0.85 + ageFrac * 0.35;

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
      frameId: frame.simulationStepId,
      simulationStepId: frame.simulationStepId,
      renderFrameId: frame.renderFrameId,
      time: frame.time,
      bornThisFrame,
      recycledThisFrame,
      aliveCount,
      capacity: this.capacity,
      peakSegmentImpact: Number(peakImpact.toFixed(4)),
      peakSegmentEta: Number(peakEta.toFixed(4)),
      peakSegmentRise: Number(peakRise.toFixed(4)),
      peakSegmentFoamAdded: Number(peakFoamAdded.toFixed(4)),
      triggeredSegmentsThisFrame: triggeredSegments,
      totalBorn: this.totalBorn,
      totalRecycled: this.totalRecycled,
      eventBatchStepId: batchStepId,
      eventLatencySteps: batchLatency,
      p95LatencySteps: this.computeP95Latency(),
      maxLatencySteps: this.maxLatencySteps,
      droppedEvents,
      asyncReadbackActive: asyncActive,
    };

    return this.telemetry;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
