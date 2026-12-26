import * as THREE from 'three';
import noiseGlsl from '../shaders/noise.glsl';
import wavesGlsl from '../shaders/waves.glsl';
import coastSdfGlsl from '../shaders/coastSdf.glsl';
import { EnvironmentState } from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import { CoastMemoryEstimate } from '../core/PerformanceMonitor';
import {
  COASTAL_ROCKS,
  COAST_BOUNDS,
} from './CoastLayout';
import { RockDistanceField } from './RockDistanceField';
import { MAX_GERSTNER_WAVES } from './WaveSpectrum';

export interface WaveFrame {
  wavesA: THREE.Vector4[];
  wavesB: THREE.Vector4[];
  waveCount: number;
  fftEnabled: boolean;
  fftDisp0: THREE.Texture;
  fftSlope0: THREE.Texture;
  fftDisp1: THREE.Texture;
  fftSlope1: THREE.Texture;
  fftStrength: number;
  waveGroupStrength: number;
  waveGroupScale: number;
  crestSharpness: number;
  waveAsymmetry: number;
  enableMacroWave: boolean;
  time: number;
  cameraPos: THREE.Vector3;
}

export interface CoastFrame {
  frameId: number;
  time: number;
  dt: number;
  state: Readonly<EnvironmentState>;
  cameraPos: THREE.Vector3;
  wave: WaveFrame;
}

export interface CoastOutputs {
  surface: THREE.Texture;
  prevSurface: THREE.Texture;
  flowImpact: THREE.Texture;
  rockFoam: THREE.Texture;
  wetMemory: THREE.Texture;
  rockSdfAtlas: THREE.Texture;
}

export interface CoastSyntheticPulse {
  enabled: boolean;
  /** World XZ direction of incoming wave pulse */
  dirX: number;
  dirZ: number;
  /** Incident horizontal speed (m/s) */
  speed: number;
  /** Waterline elevation eta (m) */
  eta: number;
  /** Waterline rise rate d(eta)/dt (m/s) */
  rise: number;
}

export interface CoastGpuTimer {
  beginGpuPass(pass: 'coastSurface' | 'coastFlow' | 'coastWetSpray'): void;
  endGpuPass(pass: 'coastSurface' | 'coastFlow' | 'coastWetSpray'): void;
}

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Pass 1: Top-down world-space projection of the actual displaced ocean mesh into the local coastal RT.
// Uses the exact same evaluateOceanWaves() and cameraPos attenuation as ocean.vert.glsl!
const COAST_SURFACE_VERT = /* glsl */ `
  #define MAX_WAVES ${MAX_GERSTNER_WAVES}
  ${noiseGlsl}
  ${wavesGlsl}

  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform float uMacroOn;
  uniform vec2 uWindDir;
  uniform float uWindSpeed;
  uniform vec2 uCoastBoundsMin;
  uniform vec2 uCoastBoundsSize;

  varying float vEta;
  varying vec2 vUin;

  void main() {
    vec2 restXZ = position.xz;
    float camDist = length(restXZ - uCameraPos.xz);

    WaveSample wsNow = evaluateOceanWaves(restXZ, uTime, camDist);
    float epsT = 0.04;
    WaveSample wsPrev = evaluateOceanWaves(restXZ, uTime - epsT, camDist);

    vec2 pXZ = restXZ + wsNow.displacement.xz * uMacroOn;
    float eta = wsNow.displacement.y * uMacroOn;

    // Material horizontal velocity from same rest coordinate q across adjacent time step
    vec2 velWave = ((wsNow.displacement.xz - wsPrev.displacement.xz) / epsT) * uMacroOn;

    // Add physical surface wind drift and shallow swash velocity (strictly 0 when wind=0 & macro=0)
    float restDepth = getRestWaterDepth(restXZ);
    vec2 velWind = uWindDir * (uWindSpeed * 0.052);
    float swashZone = smoothstep(3.2, 0.0, restDepth);
    float swashPhase = uTime * 0.78 + sin(restXZ.x * 0.19) * 1.4;
    vec2 velSwash = vec2(0.0, cos(swashPhase) * 0.55 * swashZone * uMacroOn);

    vEta = eta;
    vUin = velWave + velWind + velSwash;

    vec2 uv = (pXZ - uCoastBoundsMin) / uCoastBoundsSize;
    vec2 ndc = uv * 2.0 - 1.0;
    // Higher eta -> smaller depth Z so top-most valid water surface wins overlaps
    float ndcZ = clamp(0.5 - eta * 0.12, -0.98, 0.98);
    gl_Position = vec4(ndc, ndcZ, 1.0);
  }
`;

const COAST_SURFACE_FRAG = /* glsl */ `
  precision highp float;
  ${coastSdfGlsl}

  varying float vEta;
  varying vec2 vUin;

  void main() {
    gl_FragColor = encodeCoastSurface(vEta, vUin, 1.0);
  }
`;

// Synthetic pulse / still-water test override pass (used ONLY during deterministic A04 tests)
const COAST_SYNTHETIC_SURFACE_FRAG = /* glsl */ `
  precision highp float;
  ${coastSdfGlsl}

  uniform float uPulseEta;
  uniform vec2 uPulseVel;
  varying vec2 vUv;

  void main() {
    gl_FragColor = encodeCoastSurface(uPulseEta, uPulseVel, 1.0);
  }
`;

// Pass 2: Contact Impact I, Tangential Deflection & Counter-Rotating Leeward Vortex Field
const COAST_FLOW_FRAG = /* glsl */ `
  precision highp float;
  ${noiseGlsl}
  ${coastSdfGlsl}

  uniform sampler2D uSurfaceCurr;
  uniform sampler2D uSurfacePrev;
  uniform vec4 uRocks[4];
  uniform vec2 uCoastTexel;
  uniform float uDelta;
  uniform float uColdStart;
  uniform float uEnableContact;
  uniform float uEnableFlow;
  uniform float uPauseInjection;
  uniform float uImpactThreshold;
  uniform float uImpactBandwidth;
  uniform float uWakeStrength;
  uniform float uPulseMode;
  uniform float uPulseRise;

  varying vec2 vUv;

  float getCoastlineZLocal(float x) {
    return 6.65
      + sin(x * 0.14 + 0.4) * 0.36
      + cos(x * 0.31 - 0.8) * 0.18
      + sin(x * 0.065) * 0.55;
  }

  float getSeabedHeightLocal(vec2 xz) {
    float distSea = getCoastlineZLocal(xz.x) - xz.y;
    float h = -distSea * 0.21 - pow(max(distSea, 0.0), 1.52) * 0.115;
    float sA = smoothstep(0.0, 2.5, distSea);
    float sB = 1.0 - smoothstep(5.0, 14.0, distSea);
    h += sin(distSea * 0.65 + sin(xz.x * 0.22) * 1.4) * 0.06 * sA * sB;
    for (int i = 0; i < 4; i++) {
      float rRad = uRocks[i].z;
      if (rRad > 0.01) {
        float d = length(xz - uRocks[i].xy);
        h += exp(-pow(d / (rRad * 1.45), 2.0)) * (uRocks[i].w * 0.55);
      }
    }
    return h;
  }

  void main() {
    vec2 p = uCoastBoundsMin + vUv * uCoastBoundsSize;
    vec4 surfNow = decodeCoastSurface(texture2D(uSurfaceCurr, vUv));
    vec4 surfPrev = decodeCoastSurface(texture2D(uSurfacePrev, vUv));

    float validSurf = step(0.5, surfNow.a);
    float etaNow = surfNow.r;
    float etaPrev = surfPrev.r;
    vec2 uIn = surfNow.gb;

    float seabedY = getSeabedHeightLocal(p);
    float waterDepth = etaNow - seabedY;
    float d = sampleRockSdf(p, etaNow);
    float hGrid = max(uCoastBoundsSize.x * uCoastTexel.x, uCoastBoundsSize.y * uCoastTexel.y);
    vec3 nInfo = sampleRockSdfNormal(p, etaNow, max(hGrid, 0.05));
    vec2 n = nInfo.xy;
    float gradValid = step(0.15, nInfo.z);

    // Valid water strictly requires: ocean mesh coverage + positive depth over seabed + outside solid rock at height eta
    float validWater = validSurf * step(0.015, waterDepth) * step(0.0, d);

    if (validWater < 0.5) {
      gl_FragColor = encodeCoastFlow(vec2(0.0), 0.0, 0.0);
      return;
    }

    // 1. Physical Incident Impact Trigger (Section 8.1)
    float bandWidth = max(uImpactBandwidth * 1.45, 2.5 * hGrid);
    float band = (1.0 - smoothstep(0.0, bandWidth, d));
    float vIn = max(0.0, -dot(uIn, n));
    float rise = uColdStart > 0.5
      ? 0.0
      : (uPulseMode > 0.5
          ? max(0.0, uPulseRise)
          : max(0.0, (etaNow - etaPrev) / max(uDelta, 0.004)));

    float hit = smoothstep(uImpactThreshold, uImpactThreshold + 0.52, vIn);
    float up = smoothstep(0.015, 0.34, rise);
    float impact = validWater * gradValid * band * hit * (0.34 + 0.66 * up);
    if (uEnableContact < 0.5 || uPauseInjection > 0.5 || uColdStart > 0.5) {
      impact = 0.0;
    }

    // 2. Deflected Flow Around Actual Rock Contour + Leeward Counter-Rotating Vortices (Section 8.2)
    vec2 uFlow = uIn;
    float inSpeed = length(uIn);

    if (uEnableFlow > 0.5 && inSpeed > 0.015) {
      vec2 flowDir = uIn / inSpeed;
      vec2 tau = vec2(-n.y, n.x);

      // Smoothly remove inward normal component near rock walls (0..1.15m)
      float nearWall = (1.0 - smoothstep(0.0, 1.15, d)) * gradValid;
      float inwardComp = min(dot(uFlow, n), 0.0);
      vec2 uWall = uFlow - inwardComp * n;

      // Redirect blocked normal momentum smoothly along tangent without sign() seam discontinuity
      float tangDot = dot(uIn, tau);
      float smoothSide = tangDot / sqrt(tangDot * tangDot + 0.04);
      vec2 splitBoost = tau * (smoothSide * (-inwardComp) * 0.82);
      uFlow = mix(uFlow, uWall + splitBoost, nearWall);

      // Per-rock leeward deceleration + dual counter-rotating vortex cores (radius controls wake envelope ONLY)
      if (uWakeStrength > 0.01) {
        vec2 flowPerp = vec2(-flowDir.y, flowDir.x);
        for (int i = 0; i < 4; i++) {
          float rRad = uRocks[i].z;
          if (rRad <= 0.01) continue;
          // Only generate wake if the rock actually exists near the current waterline!
          float centerSdf = sampleRockSdf(uRocks[i].xy, etaNow);
          if (centerSdf > 0.05) continue;

          vec2 rel = p - uRocks[i].xy;
          float along = dot(rel, flowDir);
          float across = dot(rel, flowPerp);
          if (along < -0.25 * rRad || along > 3.6 * rRad || abs(across) > 2.4 * rRad) {
            continue;
          }

          // Calm low-speed leeward pocket directly behind rock center
          float leeBack = smoothstep(0.0, 0.75 * rRad, along) * (1.0 - smoothstep(1.2 * rRad, 3.2 * rRad, along));
          float centerShadow = 1.0 - smoothstep(0.0, 0.78 * rRad, abs(across));
          uFlow *= mix(1.0, 0.36, leeBack * centerShadow * min(1.0, uWakeStrength));

          // Left & right counter-rotating shear eddies trailing off rock flanks
          float sigma = max(0.38, rRad * 0.56);
          float invSigma2 = 1.0 / (sigma * sigma);
          float swirlGain = clamp(inSpeed * 0.85, 0.0, 2.0) * uWakeStrength;

          vec2 cPos = uRocks[i].xy + flowDir * (rRad * 1.05) + flowPerp * (rRad * 0.62);
          vec2 cNeg = uRocks[i].xy + flowDir * (rRad * 1.05) - flowPerp * (rRad * 0.62);

          vec2 rPos = p - cPos;
          vec2 rNeg = p - cNeg;
          vec2 vPos = vec2(-rPos.y, rPos.x) * exp(-dot(rPos, rPos) * invSigma2);
          vec2 vNeg = vec2(rNeg.y, -rNeg.x) * exp(-dot(rNeg, rNeg) * invSigma2);

          uFlow += (vPos + vNeg) * swirlGain;
        }
      }

      // Clamp max velocity and re-project once more so eddies NEVER cross into solid rock
      float spd = length(uFlow);
      if (spd > 4.8) {
        uFlow *= 4.8 / spd;
      }
      float reProjMask = (1.0 - smoothstep(0.0, 0.42, d)) * gradValid;
      uFlow -= min(dot(uFlow, n), 0.0) * n * reProjMask;
    }

    gl_FragColor = encodeCoastFlow(uFlow, clamp(impact, 0.0, 1.0), validWater);
  }
`;

// Pass 3: Local Rock Foam Advection (water-only backtrace), Exponential Decay & Injection (Section 8.3)
const COAST_FOAM_FRAG = /* glsl */ `
  precision highp float;
  ${noiseGlsl}
  ${coastSdfGlsl}

  uniform sampler2D uPrevRockFoam;
  uniform sampler2D uSurfaceCurr;
  uniform sampler2D uFlowImpact;
  uniform vec2 uCoastTexel;
  uniform float uTime;
  uniform float uDelta;
  uniform float uClear;
  uniform float uPauseInjection;
  uniform float uDisableDiffusion;
  uniform float uFoamLifetime;
  uniform float uFreshDuration;
  uniform float uMatureDuration;
  uniform float uInjectRate;

  varying vec2 vUv;

  // Water-only bilinear sample rejecting solid rock cells so foam never leaks across rock walls
  vec4 sampleFoamWaterOnly(vec2 worldP, float etaRef) {
    vec2 uv = worldXZToCoastUv(worldP);
    if (uv.x < 0.002 || uv.x > 0.998 || uv.y < 0.002 || uv.y > 0.998) {
      return vec4(0.0);
    }
    vec2 gridSize = vec2(1.0) / uCoastTexel;
    vec2 f = uv * gridSize - 0.5;
    vec2 i0 = floor(f);
    vec2 frac = clamp(f - i0, 0.0, 1.0);

    vec2 uv00 = (i0 + vec2(0.5, 0.5)) * uCoastTexel;
    vec2 uv10 = (i0 + vec2(1.5, 0.5)) * uCoastTexel;
    vec2 uv01 = (i0 + vec2(0.5, 1.5)) * uCoastTexel;
    vec2 uv11 = (i0 + vec2(1.5, 1.5)) * uCoastTexel;

    float w00 = (1.0 - frac.x) * (1.0 - frac.y) * step(0.0, sampleRockSdf(uCoastBoundsMin + uv00 * uCoastBoundsSize, etaRef));
    float w10 = frac.x * (1.0 - frac.y) * step(0.0, sampleRockSdf(uCoastBoundsMin + uv10 * uCoastBoundsSize, etaRef));
    float w01 = (1.0 - frac.x) * frac.y * step(0.0, sampleRockSdf(uCoastBoundsMin + uv01 * uCoastBoundsSize, etaRef));
    float w11 = frac.x * frac.y * step(0.0, sampleRockSdf(uCoastBoundsMin + uv11 * uCoastBoundsSize, etaRef));

    float wSum = w00 + w10 + w01 + w11;
    if (wSum < 1e-4) return vec4(0.0);

    vec4 sum =
      texture2D(uPrevRockFoam, clamp(uv00, 0.001, 0.999)) * w00 +
      texture2D(uPrevRockFoam, clamp(uv10, 0.001, 0.999)) * w10 +
      texture2D(uPrevRockFoam, clamp(uv01, 0.001, 0.999)) * w01 +
      texture2D(uPrevRockFoam, clamp(uv11, 0.001, 0.999)) * w11;
    return sum / wSum;
  }

  // Guarded semi-Lagrangian backtrace that shortens or deflects tangentially if path hits solid rock
  vec2 backtraceWaterSafe(vec2 p, vec2 vel, float dt, float etaRef, float hGrid) {
    if (dot(vel, vel) < 1e-6) return p;
    vec2 midP = p - vel * (0.5 * dt);
    vec2 midVel = vel;
    vec2 midUv = worldXZToCoastUv(midP);
    if (midUv.x >= 0.002 && midUv.x <= 0.998 && midUv.y >= 0.002 && midUv.y <= 0.998) {
      vec4 midFlow = decodeCoastFlow(texture2D(uFlowImpact, midUv));
      if (midFlow.a > 0.5) {
        midVel = midFlow.rg;
      }
    }
    vec2 targetP = p - midVel * dt;
    float dMid = sampleRockSdf(midP, etaRef);
    float dEnd = sampleRockSdf(targetP, etaRef);

    if (dMid < 0.0 || dEnd < 0.0) {
      // Project backtrace step onto tangent of rock boundary so flow slides around rock cleanly
      vec3 nInfo = sampleRockSdfNormal(p, etaRef, max(hGrid, 0.05));
      if (nInfo.z > 0.15) {
        vec2 n = nInfo.xy;
        vec2 tangVel = midVel - dot(midVel, n) * n;
        vec2 slideP = p - tangVel * (dt * 0.65);
        if (sampleRockSdf(slideP, etaRef) >= 0.0) {
          return slideP;
        }
      }
      return p;
    }
    return targetP;
  }

  void main() {
    if (uClear > 0.5) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec2 p = uCoastBoundsMin + vUv * uCoastBoundsSize;
    vec4 surf = decodeCoastSurface(texture2D(uSurfaceCurr, vUv));
    vec4 flow = decodeCoastFlow(texture2D(uFlowImpact, vUv));

    float eta = surf.r;
    float validWater = flow.a;
    float d = sampleRockSdf(p, eta);

    // Clear foam inside rock or dry beach so buried values NEVER reappear when water recedes
    if (validWater < 0.5 || d < 0.0) {
      gl_FragColor = vec4(0.0);
      return;
    }

    float dt = clamp(uDelta, 0.0, 0.10);
    if (dt <= 0.00001) {
      gl_FragColor = texture2D(uPrevRockFoam, vUv);
      return;
    }

    float hGrid = max(uCoastBoundsSize.x * uCoastTexel.x, uCoastBoundsSize.y * uCoastTexel.y);
    vec2 uFlow = flow.rg;
    float impact = uPauseInjection > 0.5 ? 0.0 : flow.b;

    // 1. Guarded Semi-Lagrangian Advection (Surface R/G/A at 1.0x Uflow; Submerged Bubbles B at 0.65x Uflow)
    vec2 prevSurfP = backtraceWaterSafe(p, uFlow, dt, eta, hGrid);
    vec4 advSurf = sampleFoamWaterOnly(prevSurfP, eta);

    vec2 prevBubP = backtraceWaterSafe(p, uFlow * 0.65, dt, eta, hGrid);
    float advBub = sampleFoamWaterOnly(prevBubP, eta).b;

    // Gentle water-only lateral diffusion for surface foam & wider diffusion for bubbles
    if (uDisableDiffusion < 0.5) {
      vec2 stepX = vec2(uCoastBoundsSize.x * uCoastTexel.x * 1.15, 0.0);
      vec2 stepZ = vec2(0.0, uCoastBoundsSize.y * uCoastTexel.y * 1.15);

      float wL = step(0.0, sampleRockSdf(prevSurfP - stepX, eta));
      float wR = step(0.0, sampleRockSdf(prevSurfP + stepX, eta));
      float wD = step(0.0, sampleRockSdf(prevSurfP - stepZ, eta));
      float wU = step(0.0, sampleRockSdf(prevSurfP + stepZ, eta));
      float wTot = wL + wR + wD + wU;

      if (wTot > 0.5) {
        vec4 nAvg = (
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevSurfP - stepX), 0.001, 0.999)) * wL +
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevSurfP + stepX), 0.001, 0.999)) * wR +
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevSurfP - stepZ), 0.001, 0.999)) * wD +
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevSurfP + stepZ), 0.001, 0.999)) * wU
        ) / wTot;
        advSurf.ra = mix(advSurf.ra, nAvg.ra, clamp(dt * 1.15, 0.0, 0.22));
      }

      vec2 bStepX = stepX * 1.65;
      vec2 bStepZ = stepZ * 1.65;
      float bwL = step(0.0, sampleRockSdf(prevBubP - bStepX, eta));
      float bwR = step(0.0, sampleRockSdf(prevBubP + bStepX, eta));
      float bwD = step(0.0, sampleRockSdf(prevBubP - bStepZ, eta));
      float bwU = step(0.0, sampleRockSdf(prevBubP + bStepZ, eta));
      float bwTot = bwL + bwR + bwD + bwU;
      if (bwTot > 0.5) {
        float bAvg = (
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevBubP - bStepX), 0.001, 0.999)).b * bwL +
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevBubP + bStepX), 0.001, 0.999)).b * bwR +
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevBubP - bStepZ), 0.001, 0.999)).b * bwD +
          texture2D(uPrevRockFoam, clamp(worldXZToCoastUv(prevBubP + bStepZ), 0.001, 0.999)).b * bwU
        ) / bwTot;
        advBub = mix(advBub, bAvg, clamp(dt * 1.95, 0.0, 0.35));
      }
    }

    // 2. Physically Calibrated Exponential Decay (Section 8.3: e^(-dt/tau))
    // Slight crevice retention near indented rock slots (< 0.22m), strictly decaying (never regenerating!)
    float tauSurf = max(0.5, uFoamLifetime);
    float tauThick = max(0.4, tauSurf * 0.62);
    float tauBub = max(0.6, tauSurf * 1.28);

    float oldDensity = advSurf.r * exp(-dt / tauSurf);
    float oldThick = advSurf.a * exp(-dt / tauThick);
    float oldBub = advBub * exp(-dt / tauBub);
    float ageSpan = max(0.8, uFreshDuration + uMatureDuration);
    float oldFresh = max(0.0, advSurf.g - dt / ageSpan);

    // Prevent RGBA8 quantization stall on low-precision fallback
    if (uCoastEncoded > 0.5) {
      if (oldDensity < 0.006) oldDensity = 0.0;
      if (oldThick < 0.006) oldThick = 0.0;
      if (oldBub < 0.006) oldBub = 0.0;
    }

    // 3. Time-Step-Independent Injection: s = 1 - exp(-k * I * dt)
    float s = 1.0 - exp(-uInjectRate * impact * dt);
    float nextDensity = clamp(oldDensity + (1.0 - oldDensity) * s, 0.0, 1.0);
    float addedD = max(0.0, nextDensity - oldDensity);
    float freshBlend = clamp(addedD / max(nextDensity, 0.001), 0.0, 1.0);
    float nextFresh = nextDensity > 0.004 ? clamp(mix(oldFresh, 1.0, freshBlend), 0.0, 1.0) : 0.0;

    float sBub = 1.0 - exp(-uInjectRate * 1.15 * impact * dt);
    float nextBub = clamp(oldBub + (1.0 - oldBub) * sBub, 0.0, 1.0);

    float sThick = 1.0 - exp(-uInjectRate * 1.25 * impact * dt);
    float nextThick = clamp(oldThick + (1.0 - oldThick) * sThick, 0.0, 1.0);

    gl_FragColor = vec4(nextDensity, nextFresh, nextBub, nextThick);
  }
`;

// Pass 4: Persistent Rock Wetness Memory (Section 9.1)
// R = remembered peak splash reach Y (m), G = drying wetness [0..1], B = recent impact memory, A = crevice foam memory
const COAST_WET_FRAG = /* glsl */ `
  precision highp float;
  ${coastSdfGlsl}

  uniform sampler2D uPrevWet;
  uniform sampler2D uSurfaceCurr;
  uniform sampler2D uFlowImpact;
  uniform sampler2D uRockFoam;
  uniform vec2 uCoastTexel;
  uniform float uDelta;
  uniform float uClear;
  uniform float uWaveHeight;
  uniform float uWetDryTime;
  uniform float uPauseInjection;

  varying vec2 vUv;

  void main() {
    vec2 p = uCoastBoundsMin + vUv * uCoastBoundsSize;
    vec4 surfHere = decodeCoastSurface(texture2D(uSurfaceCurr, vUv));
    float etaHere = surfHere.a > 0.5 ? surfHere.r : -0.35;

    if (uClear > 0.5) {
      gl_FragColor = encodeCoastWet(etaHere, 0.0, 0.0, 0.0);
      return;
    }

    float dt = clamp(uDelta, 0.0, 0.12);
    vec4 prev = decodeCoastWet(texture2D(uPrevWet, vUv));
    if (dt <= 0.00001) {
      gl_FragColor = encodeCoastWet(prev.r, prev.g, prev.b, prev.a);
      return;
    }

    // For rock-interior pixels near the rock perimeter, offset along outward SDF normal by 1.5 grid cells
    // so rock wall shading samples real water-side eta, impact I, and foam freshness (Section 9.1)
    float hGrid = max(uCoastBoundsSize.x * uCoastTexel.x, uCoastBoundsSize.y * uCoastTexel.y);
    float dHere = sampleRockSdf(p, etaHere);
    vec2 sampleP = p;
    if (dHere < 0.0 && dHere > -0.85) {
      vec3 nInfo = sampleRockSdfNormal(p, etaHere, max(hGrid, 0.05));
      if (nInfo.z > 0.15) {
        sampleP = p + nInfo.xy * (abs(dHere) + 1.5 * hGrid);
      }
    }

    vec2 sUv = clamp(worldXZToCoastUv(sampleP), 0.001, 0.999);
    vec4 surfAdj = decodeCoastSurface(texture2D(uSurfaceCurr, sUv));
    vec4 flowAdj = decodeCoastFlow(texture2D(uFlowImpact, sUv));
    vec4 foamAdj = texture2D(uRockFoam, sUv);

    float eta = surfAdj.a > 0.5 ? surfAdj.r : etaHere;
    float impact = (flowAdj.a > 0.5 && uPauseInjection < 0.5) ? flowAdj.b : 0.0;

    // Instantaneous wash reach = live waterline eta + impact splash climb (0.08..0.45m)
    float splashReach = mix(0.10, 0.44, clamp(uWaveHeight / 2.25, 0.0, 1.0));
    float instantReach = eta + impact * splashReach;

    float prevReach = prev.r;
    float prevHumid = prev.g;
    float prevImpMem = prev.b;
    float prevCrevMem = prev.a;

    float tauDry = max(1.5, uWetDryTime);
    float decayedHumid = prevHumid * exp(-dt / tauDry);
    if (uCoastEncoded > 0.5 && decayedHumid < 0.008) decayedHumid = 0.0;

    float nextReach = prevReach;
    float nextHumid = decayedHumid;

    // Only refresh high-water mark when a wave actually reaches or exceeds the remembered mark!
    // Smaller subsequent waves NEVER erase an older taller wave's drying wet line,
    // and constant low water NEVER infinitely refreshes the high mark!
    if (surfAdj.a > 0.5) {
      if (instantReach >= prevReach - 0.015) {
        nextReach = max(prevReach, instantReach);
        nextHumid = 1.0;
      } else {
        // High mark relaxes slowly only as the upper wet band dries out
        float relaxRate = dt / (tauDry * 1.45);
        nextReach = mix(prevReach, max(eta, prevReach - 0.25), clamp(relaxRate * (1.0 - decayedHumid * 0.65), 0.0, 0.25));
        // If current water is still above dry floor, keep lower-level humidity floor only below eta
        if (prevReach <= eta + 0.03) {
          nextReach = eta;
          nextHumid = max(nextHumid, 0.92);
        }
      }
    }

    float nextImpMem = max(prevImpMem * exp(-dt / 1.8), impact);
    float nextCrevMem = max(prevCrevMem * exp(-dt / 3.8), foamAdj.r * (0.45 + 0.55 * foamAdj.g));

    gl_FragColor = encodeCoastWet(nextReach, clamp(nextHumid, 0.0, 1.0), clamp(nextImpMem, 0.0, 1.0), clamp(nextCrevMem, 0.0, 1.0));
  }
`;

// Synthetic spot injection shader for A04 pure-decay verification
const COAST_SPOT_INJECT_FRAG = /* glsl */ `
  precision highp float;
  ${coastSdfGlsl}
  uniform vec2 uSpotCenter;
  uniform float uSpotRadius;
  uniform float uSpotDensity;
  varying vec2 vUv;
  void main() {
    vec2 p = uCoastBoundsMin + vUv * uCoastBoundsSize;
    float dist = length(p - uSpotCenter);
    float m = 1.0 - smoothstep(uSpotRadius * 0.7, uSpotRadius, dist);
    float d = uSpotDensity * m;
    gl_FragColor = vec4(d, d > 0.01 ? 1.0 : 0.0, d * 0.8, d * 0.9);
  }
`;

export class CoastalInteraction {
  public gridX: number;
  public gridZ: number;

  private readonly supportsFloatRT: boolean;
  private readonly rtType: THREE.TextureDataType;
  private sdf: RockDistanceField;

  private surfaceCurrRT: THREE.WebGLRenderTarget;
  private surfacePrevRT: THREE.WebGLRenderTarget;
  private flowImpactRT: THREE.WebGLRenderTarget;
  private rockFoamPingRT: THREE.WebGLRenderTarget;
  private rockFoamPongRT: THREE.WebGLRenderTarget;
  private wetPingRT: THREE.WebGLRenderTarget;
  private wetPongRT: THREE.WebGLRenderTarget;

  private readonly surfaceScene: THREE.Scene;
  private readonly surfaceCamera: THREE.OrthographicCamera;
  private readonly surfaceMesh: THREE.Mesh;
  private readonly surfaceMat: THREE.ShaderMaterial;

  private readonly quadScene: THREE.Scene;
  private readonly quadCamera: THREE.OrthographicCamera;
  private readonly quadMesh: THREE.Mesh;

  private readonly syntheticSurfMat: THREE.ShaderMaterial;
  private readonly flowMat: THREE.ShaderMaterial;
  private readonly foamMat: THREE.ShaderMaterial;
  private readonly wetMat: THREE.ShaderMaterial;
  private readonly spotMat: THREE.ShaderMaterial;

  private needsReset = true;
  private lastTime = -999;
  private lastFrameId = -1;
  private syntheticPulse: CoastSyntheticPulse = {
    enabled: false,
    dirX: 0,
    dirZ: 1,
    speed: 0,
    eta: 0,
    rise: 0,
  };
  private disableDiffusionForTest = false;

  private readonly boundsMinVec = new THREE.Vector2(
    COAST_BOUNDS.minX,
    COAST_BOUNDS.minZ
  );
  private readonly boundsSizeVec = new THREE.Vector2(
    COAST_BOUNDS.sizeX,
    COAST_BOUNDS.sizeZ
  );
  private readonly texelVec = new THREE.Vector2();
  private readonly sdfParamsA = new THREE.Vector4();
  private readonly sdfParamsB = new THREE.Vector4();
  private readonly sdfAtlasInfo = new THREE.Vector4();
  private readonly rockUniforms: THREE.Vector4[];
  private readonly windDirVec = new THREE.Vector2();
  private readonly savedClearColor = new THREE.Color();
  private readonly savedViewport = new THREE.Vector4();
  private readonly savedScissor = new THREE.Vector4();

  constructor(
    supportsFloatRT: boolean,
    profile: QualityProfile,
    sdf: RockDistanceField
  ) {
    this.supportsFloatRT = supportsFloatRT;
    this.rtType = supportsFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.gridX = profile.coastGridX;
    this.gridZ = profile.coastGridZ;
    this.sdf = sdf;

    this.rockUniforms = COASTAL_ROCKS.map(
      (r) => new THREE.Vector4(r.x, r.z, r.radius, r.height)
    );
    while (this.rockUniforms.length < 4) {
      this.rockUniforms.push(new THREE.Vector4(0, 0, 0, 0));
    }

    this.syncSdfUniformVectors();

    this.surfaceCurrRT = this.createRT(this.gridX, this.gridZ, true);
    this.surfacePrevRT = this.createRT(this.gridX, this.gridZ, true);
    this.flowImpactRT = this.createRT(this.gridX, this.gridZ, false);
    this.rockFoamPingRT = this.createRT(this.gridX, this.gridZ, false);
    this.rockFoamPongRT = this.createRT(this.gridX, this.gridZ, false);
    this.wetPingRT = this.createRT(this.gridX, this.gridZ, false);
    this.wetPongRT = this.createRT(this.gridX, this.gridZ, false);

    // Local ocean surface top-down projection grid (padded 4m outside bounds so displaced vertices cover edges cleanly)
    const surfGeo = new THREE.PlaneGeometry(
      COAST_BOUNDS.sizeX + 8.0,
      COAST_BOUNDS.sizeZ + 8.0,
      140,
      100
    );
    surfGeo.rotateX(-Math.PI / 2);
    surfGeo.translate(
      COAST_BOUNDS.minX + COAST_BOUNDS.sizeX * 0.5,
      0,
      COAST_BOUNDS.minZ + COAST_BOUNDS.sizeZ * 0.5
    );

    const dummyWaves = Array.from(
      { length: MAX_GERSTNER_WAVES },
      () => new THREE.Vector4()
    );

    this.surfaceMat = new THREE.ShaderMaterial({
      vertexShader: COAST_SURFACE_VERT,
      fragmentShader: COAST_SURFACE_FRAG,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: true,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uTime: { value: 0 },
        uCameraPos: { value: new THREE.Vector3(0, 2.15, 10) },
        uMacroOn: { value: 1.0 },
        uWindDir: { value: new THREE.Vector2(0.46, 0.88) },
        uWindSpeed: { value: 5.2 },
        uWavesA: { value: dummyWaves },
        uWavesB: { value: dummyWaves },
        uWaveCount: { value: MAX_GERSTNER_WAVES },
        uUseFft: { value: 0 },
        uFftDisp0: { value: null },
        uFftSlope0: { value: null },
        uFftDisp1: { value: null },
        uFftSlope1: { value: null },
        uFftStrength: { value: 0.85 },
        uWaveGroupStrength: { value: 0.58 },
        uWaveGroupScale: { value: 1.0 },
        uCrestSharpness: { value: 0.68 },
        uWaveAsymmetry: { value: 0.56 },
        uRocks: { value: this.rockUniforms },
      },
    });

    this.surfaceScene = new THREE.Scene();
    this.surfaceCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -2, 2);
    this.surfaceMesh = new THREE.Mesh(surfGeo, this.surfaceMat);
    this.surfaceMesh.frustumCulled = false;
    this.surfaceScene.add(this.surfaceMesh);

    this.quadScene = new THREE.Scene();
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.syntheticSurfMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COAST_SYNTHETIC_SURFACE_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uPulseEta: { value: 0 },
        uPulseVel: { value: new THREE.Vector2(0, 0) },
      },
    });

    this.flowMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COAST_FLOW_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uSurfaceCurr: { value: null },
        uSurfacePrev: { value: null },
        uRocks: { value: this.rockUniforms },
        uCoastTexel: { value: this.texelVec },
        uDelta: { value: 1 / 60 },
        uColdStart: { value: 1.0 },
        uEnableContact: { value: 1.0 },
        uEnableFlow: { value: 1.0 },
        uPauseInjection: { value: 0.0 },
        uImpactThreshold: { value: 0.10 },
        uImpactBandwidth: { value: 0.24 },
        uWakeStrength: { value: 0.85 },
        uPulseMode: { value: 0.0 },
        uPulseRise: { value: 0.0 },
      },
    });

    this.foamMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COAST_FOAM_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uPrevRockFoam: { value: null },
        uSurfaceCurr: { value: null },
        uFlowImpact: { value: null },
        uCoastTexel: { value: this.texelVec },
        uTime: { value: 0 },
        uDelta: { value: 1 / 60 },
        uClear: { value: 0 },
        uPauseInjection: { value: 0 },
        uDisableDiffusion: { value: 0 },
        uFoamLifetime: { value: 3.4 },
        uFreshDuration: { value: 0.8 },
        uMatureDuration: { value: 2.6 },
        uInjectRate: { value: 6.5 },
      },
    });

    this.wetMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COAST_WET_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uPrevWet: { value: null },
        uSurfaceCurr: { value: null },
        uFlowImpact: { value: null },
        uRockFoam: { value: null },
        uCoastTexel: { value: this.texelVec },
        uDelta: { value: 1 / 60 },
        uClear: { value: 0 },
        uWaveHeight: { value: 0.82 },
        uWetDryTime: { value: 6.5 },
        uPauseInjection: { value: 0 },
      },
    });

    this.spotMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COAST_SPOT_INJECT_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uSpotCenter: { value: new THREE.Vector2(0, 0) },
        uSpotRadius: { value: 1.0 },
        uSpotDensity: { value: 0.8 },
      },
    });

    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.flowMat);
    this.quadScene.add(this.quadMesh);
  }

  private createSharedSdfUniforms() {
    return {
      uCoastBoundsMin: { value: this.boundsMinVec },
      uCoastBoundsSize: { value: this.boundsSizeVec },
      uRockSdfAtlas: { value: this.sdf.texture },
      uSdfHeightParamsA: { value: this.sdfParamsA },
      uSdfHeightParamsB: { value: this.sdfParamsB },
      uSdfAtlasInfo: { value: this.sdfAtlasInfo },
      uCoastEncoded: { value: this.supportsFloatRT ? 0.0 : 1.0 },
    };
  }

  private syncSdfUniformVectors(): void {
    const c = this.sdf.config;
    this.texelVec.set(1.0 / this.gridX, 1.0 / this.gridZ);
    this.sdfParamsA.set(c.yMin, c.yBandLo, c.yBandHi, c.yMax);
    this.sdfParamsB.set(
      this.sdf.bandIdxLo,
      this.sdf.bandIdxHi,
      c.slices - 1,
      c.maxDist
    );
    this.sdfAtlasInfo.set(
      this.sdf.atlasCols,
      this.sdf.atlasRows,
      0.5 / c.gridX,
      0.5 / c.gridZ
    );
  }

  private createRT(
    w: number,
    h: number,
    withDepth: boolean
  ): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
      type: this.rtType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: withDepth,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }

  public get outputs(): CoastOutputs {
    return {
      surface: this.surfaceCurrRT.texture,
      prevSurface: this.surfacePrevRT.texture,
      flowImpact: this.flowImpactRT.texture,
      rockFoam: this.rockFoamPingRT.texture,
      wetMemory: this.wetPingRT.texture,
      rockSdfAtlas: this.sdf.texture,
    };
  }

  public get sharedSdfUniformValues() {
    return {
      boundsMin: this.boundsMinVec,
      boundsSize: this.boundsSizeVec,
      sdfAtlas: this.sdf.texture,
      heightParamsA: this.sdfParamsA,
      heightParamsB: this.sdfParamsB,
      atlasInfo: this.sdfAtlasInfo,
      encoded: this.supportsFloatRT ? 0.0 : 1.0,
    };
  }

  public getMemoryEstimate(fallbackReason: string | null): CoastMemoryEstimate {
    const bpp = this.supportsFloatRT ? 8 : 4;
    const pixels = this.gridX * this.gridZ;
    // 7 RGBA RTs (surface x2 + depth x2, flow x1, rockFoam x2, wetMemory x2)
    const colorBytes = 7 * pixels * bpp;
    const depthBytes = 2 * pixels * 4;
    const cm = Math.round((COAST_BOUNDS.sizeX * 100) / this.gridX);
    return {
      renderTargets: 7,
      rtBytes: colorBytes + depthBytes,
      staticTextureBytes: this.sdf.byteLength,
      coastGridLabel: `${this.gridX}×${this.gridZ}×${this.sdf.config.slices} (${cm} cm/px)`,
      fallbackReason,
    };
  }

  public setSyntheticPulse(pulse: Partial<CoastSyntheticPulse>): void {
    this.syntheticPulse = { ...this.syntheticPulse, ...pulse };
  }

  public setDisableDiffusionForTest(disabled: boolean): void {
    this.disableDiffusionForTest = disabled;
  }

  public reset(
    _reason: 'init' | 'seek' | 'quality' | 'benchmark' | 'restore'
  ): void {
    this.needsReset = true;
    this.lastTime = -999;
    this.lastFrameId = -1;
  }

  public applyQuality(profile: QualityProfile, newSdf: RockDistanceField): void {
    this.sdf = newSdf;
    const sizeChanged =
      this.gridX !== profile.coastGridX || this.gridZ !== profile.coastGridZ;
    this.gridX = profile.coastGridX;
    this.gridZ = profile.coastGridZ;
    this.syncSdfUniformVectors();

    const mats = [
      this.surfaceMat,
      this.syntheticSurfMat,
      this.flowMat,
      this.foamMat,
      this.wetMat,
      this.spotMat,
    ];
    for (const m of mats) {
      m.uniforms.uRockSdfAtlas.value = this.sdf.texture;
    }

    if (sizeChanged) {
      this.surfaceCurrRT.dispose();
      this.surfacePrevRT.dispose();
      this.flowImpactRT.dispose();
      this.rockFoamPingRT.dispose();
      this.rockFoamPongRT.dispose();
      this.wetPingRT.dispose();
      this.wetPongRT.dispose();

      this.surfaceCurrRT = this.createRT(this.gridX, this.gridZ, true);
      this.surfacePrevRT = this.createRT(this.gridX, this.gridZ, true);
      this.flowImpactRT = this.createRT(this.gridX, this.gridZ, false);
      this.rockFoamPingRT = this.createRT(this.gridX, this.gridZ, false);
      this.rockFoamPongRT = this.createRT(this.gridX, this.gridZ, false);
      this.wetPingRT = this.createRT(this.gridX, this.gridZ, false);
      this.wetPongRT = this.createRT(this.gridX, this.gridZ, false);
    }

    this.reset('quality');
  }

  /**
   * Injects a clean synthetic Gaussian spot into rockFoamPingRT for Section 8.3 A04 decay tests.
   */
  public injectSyntheticFoamSpot(
    renderer: THREE.WebGLRenderer,
    centerX: number,
    centerZ: number,
    radius = 0.8,
    density = 0.8
  ): void {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.spotMat.uniforms.uSpotCenter.value.set(centerX, centerZ);
    this.spotMat.uniforms.uSpotRadius.value = radius;
    this.spotMat.uniforms.uSpotDensity.value = density;
    this.quadMesh.material = this.spotMat;
    renderer.setRenderTarget(this.rockFoamPingRT);
    renderer.render(this.quadScene, this.quadCamera);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  /**
   * Reads back a small rectangular region of any coastal RT for automated tests ONLY (never called in main loop).
   */
  public readRenderTargetForTest(
    renderer: THREE.WebGLRenderer,
    which: 'surface' | 'flowImpact' | 'rockFoam' | 'wetMemory'
  ): { width: number; height: number; data: Float32Array } {
    const rt =
      which === 'surface'
        ? this.surfaceCurrRT
        : which === 'flowImpact'
        ? this.flowImpactRT
        : which === 'rockFoam'
        ? this.rockFoamPingRT
        : this.wetPingRT;
    const w = rt.width;
    const h = rt.height;
    const out = new Float32Array(w * h * 4);
    if (this.supportsFloatRT) {
      // Read HalfFloat via Float32 if supported, else Uint16 -> float16 decode
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      try {
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
      } catch {
        const u16 = new Uint16Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.HALF_FLOAT, u16);
        for (let i = 0; i < u16.length; i++) {
          out[i] = halfToFloat(u16[i]);
        }
      }
      renderer.setRenderTarget(prevTarget);
    } else {
      const u8 = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, u8);
      for (let i = 0; i < u8.length; i++) {
        out[i] = u8[i] / 255.0;
      }
    }
    return { width: w, height: h, data: out };
  }

  public update(
    renderer: THREE.WebGLRenderer,
    frame: CoastFrame,
    timer?: CoastGpuTimer
  ): CoastOutputs {
    // Guard against re-simulating the exact same paused/repeated frame
    if (frame.dt <= 0 && !this.needsReset && frame.frameId === this.lastFrameId) {
      return this.outputs;
    }

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.savedClearColor);
    renderer.getViewport(this.savedViewport);
    renderer.getScissor(this.savedScissor);
    const prevScissorTest = renderer.getScissorTest();

    renderer.setScissorTest(false);
    renderer.autoClear = false;

    const timeJump =
      this.needsReset ||
      Math.abs(frame.time - this.lastTime) > 1.8 ||
      frame.time < this.lastTime - 0.001;

    // Sub-step if dt > 1/30s (max 3 substeps, Section 7.2)
    const rawDt = timeJump ? 0 : Math.max(0, frame.dt);
    const subSteps =
      rawDt > 1 / 30 ? Math.min(3, Math.ceil(rawDt / (1 / 30))) : 1;
    const stepDt = rawDt / subSteps;

    // 1. Pass 1: Local Surface Height & Incident Velocity (coastSurface)
    timer?.beginGpuPass('coastSurface');
    // Swap previous surface RT before writing new current surface
    const tmpSurf = this.surfacePrevRT;
    this.surfacePrevRT = this.surfaceCurrRT;
    this.surfaceCurrRT = tmpSurf;

    this.renderSurfacePass(renderer, frame, this.surfaceCurrRT);

    if (timeJump) {
      // Cold start / seek: sync prevSurface == currSurface so (etaNow - etaPrev) == 0 -> ZERO startup flash!
      this.renderSurfacePass(renderer, frame, this.surfacePrevRT);
    }
    timer?.endGpuPass('coastSurface');

    // 2. Pass 2: Impact, Deflected Flow & Leeward Vortex (coastFlow)
    timer?.beginGpuPass('coastFlow');
    const fu = this.flowMat.uniforms;
    fu.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    fu.uSurfacePrev.value = this.surfacePrevRT.texture;
    fu.uDelta.value = Math.max(rawDt, 1 / 60);
    fu.uColdStart.value = timeJump ? 1.0 : 0.0;
    fu.uEnableContact.value = frame.state.enableCoastContact ? 1.0 : 0.0;
    fu.uEnableFlow.value = frame.state.enableCoastFlow ? 1.0 : 0.0;
    fu.uPauseInjection.value = frame.state.pauseFoamInjection ? 1.0 : 0.0;
    fu.uImpactThreshold.value = frame.state.coastImpactThreshold;
    fu.uImpactBandwidth.value = frame.state.coastImpactBandwidth;
    fu.uWakeStrength.value = frame.state.coastWakeStrength;
    fu.uPulseMode.value = this.syntheticPulse.enabled ? 1.0 : 0.0;
    fu.uPulseRise.value = this.syntheticPulse.rise;

    this.quadMesh.material = this.flowMat;
    renderer.setRenderTarget(this.flowImpactRT);
    renderer.render(this.quadScene, this.quadCamera);
    timer?.endGpuPass('coastFlow');

    // 3. Pass 3 & 4: Local Rock Foam + Wetness Memory (coastWetSpray)
    timer?.beginGpuPass('coastWetSpray');
    const foamU = this.foamMat.uniforms;
    foamU.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    foamU.uFlowImpact.value = this.flowImpactRT.texture;
    foamU.uTime.value = frame.time;
    foamU.uPauseInjection.value = frame.state.pauseFoamInjection ? 1.0 : 0.0;
    foamU.uDisableDiffusion.value = this.disableDiffusionForTest ? 1.0 : 0.0;
    foamU.uFoamLifetime.value = frame.state.coastFoamLifetime;
    foamU.uFreshDuration.value = frame.state.freshFoamDuration;
    foamU.uMatureDuration.value = frame.state.matureFoamDuration;
    foamU.uInjectRate.value = 11.5;

    const wetU = this.wetMat.uniforms;
    wetU.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    wetU.uFlowImpact.value = this.flowImpactRT.texture;
    wetU.uWaveHeight.value = frame.state.waveHeight;
    wetU.uWetDryTime.value = frame.state.coastWetDryTime;
    wetU.uPauseInjection.value = frame.state.pauseFoamInjection ? 1.0 : 0.0;

    if (timeJump) {
      // Clear local foam and initialize wetness cleanly to current water level (no stale flashes)
      foamU.uClear.value = 1.0;
      foamU.uPrevRockFoam.value = this.rockFoamPongRT.texture;
      this.quadMesh.material = this.foamMat;
      renderer.setRenderTarget(this.rockFoamPingRT);
      renderer.render(this.quadScene, this.quadCamera);
      foamU.uClear.value = 0.0;

      wetU.uClear.value = 1.0;
      wetU.uPrevWet.value = this.wetPongRT.texture;
      wetU.uRockFoam.value = this.rockFoamPingRT.texture;
      this.quadMesh.material = this.wetMat;
      renderer.setRenderTarget(this.wetPingRT);
      renderer.render(this.quadScene, this.quadCamera);
      wetU.uClear.value = 0.0;
    } else if (rawDt > 0.00001) {
      for (let s = 0; s < subSteps; s++) {
        foamU.uClear.value = 0.0;
        foamU.uDelta.value = stepDt;
        foamU.uPrevRockFoam.value = this.rockFoamPingRT.texture;
        this.quadMesh.material = this.foamMat;
        renderer.setRenderTarget(this.rockFoamPongRT);
        renderer.render(this.quadScene, this.quadCamera);
        const tmpF = this.rockFoamPingRT;
        this.rockFoamPingRT = this.rockFoamPongRT;
        this.rockFoamPongRT = tmpF;

        wetU.uClear.value = 0.0;
        wetU.uDelta.value = stepDt;
        wetU.uPrevWet.value = this.wetPingRT.texture;
        wetU.uRockFoam.value = this.rockFoamPingRT.texture;
        this.quadMesh.material = this.wetMat;
        renderer.setRenderTarget(this.wetPongRT);
        renderer.render(this.quadScene, this.quadCamera);
        const tmpW = this.wetPingRT;
        this.wetPingRT = this.wetPongRT;
        this.wetPongRT = tmpW;
      }
    }
    timer?.endGpuPass('coastWetSpray');

    this.needsReset = false;
    this.lastTime = frame.time;
    this.lastFrameId = frame.frameId;

    // Strictly restore renderer state
    renderer.setRenderTarget(prevTarget);
    renderer.setViewport(this.savedViewport);
    renderer.setScissor(this.savedScissor);
    renderer.setScissorTest(prevScissorTest);
    renderer.setClearColor(this.savedClearColor, prevClearAlpha);
    renderer.autoClear = prevAutoClear;

    return this.outputs;
  }

  private renderSurfacePass(
    renderer: THREE.WebGLRenderer,
    frame: CoastFrame,
    target: THREE.WebGLRenderTarget
  ): void {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0.0);
    renderer.clear(true, true, false);

    if (this.syntheticPulse.enabled) {
      this.syntheticSurfMat.uniforms.uPulseEta.value = this.syntheticPulse.eta;
      this.syntheticSurfMat.uniforms.uPulseVel.value.set(
        this.syntheticPulse.dirX * this.syntheticPulse.speed,
        this.syntheticPulse.dirZ * this.syntheticPulse.speed
      );
      this.quadMesh.material = this.syntheticSurfMat;
      renderer.render(this.quadScene, this.quadCamera);
      return;
    }

    const w = frame.wave;
    const su = this.surfaceMat.uniforms;
    this.windDirVec.set(
      Math.sin(frame.state.windDirection),
      Math.cos(frame.state.windDirection)
    );
    su.uTime.value = w.time;
    su.uCameraPos.value.copy(w.cameraPos);
    su.uMacroOn.value = w.enableMacroWave ? 1.0 : 0.0;
    su.uWindDir.value.copy(this.windDirVec);
    su.uWindSpeed.value = frame.state.windSpeed;
    su.uWavesA.value = w.wavesA;
    su.uWavesB.value = w.wavesB;
    su.uWaveCount.value = w.waveCount;
    su.uUseFft.value = w.fftEnabled ? 1.0 : 0.0;
    su.uFftDisp0.value = w.fftDisp0;
    su.uFftSlope0.value = w.fftSlope0;
    su.uFftDisp1.value = w.fftDisp1;
    su.uFftSlope1.value = w.fftSlope1;
    su.uFftStrength.value = w.fftStrength;
    su.uWaveGroupStrength.value = w.waveGroupStrength;
    su.uWaveGroupScale.value = w.waveGroupScale;
    su.uCrestSharpness.value = w.crestSharpness;
    su.uWaveAsymmetry.value = w.waveAsymmetry;

    renderer.render(this.surfaceScene, this.surfaceCamera);
  }

  public dispose(): void {
    this.surfaceCurrRT.dispose();
    this.surfacePrevRT.dispose();
    this.flowImpactRT.dispose();
    this.rockFoamPingRT.dispose();
    this.rockFoamPongRT.dispose();
    this.wetPingRT.dispose();
    this.wetPongRT.dispose();
    this.surfaceMesh.geometry.dispose();
    this.surfaceMat.dispose();
    this.quadMesh.geometry.dispose();
    this.syntheticSurfMat.dispose();
    this.flowMat.dispose();
    this.foamMat.dispose();
    this.wetMat.dispose();
    this.spotMat.dispose();
  }
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : s ? -Infinity : Infinity;
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}
