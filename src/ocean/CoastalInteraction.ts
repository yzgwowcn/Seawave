import * as THREE from 'three';
import breakersGlsl from '../shaders/breakers.glsl';
import { CoastResponse } from './CoastResponse';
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

export const MAX_COAST_EVENT_SEGMENTS = 64;

export interface WaveFrame {
  wavesA: THREE.Vector4[];
  wavesB: THREE.Vector4[];
  waveCount: number;
  fftEnabled: boolean;
  fftDisp0: THREE.Texture;
  fftSlope0: THREE.Texture;
  fftDisp1: THREE.Texture;
  fftSlope1: THREE.Texture;
  fftPrevDisp0: THREE.Texture;
  fftPrevDisp1: THREE.Texture;
  fftPrevDt: number;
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
  /** Simulation step counter (increments ONLY when dt > 0 or on explicit reset) */
  simulationStepId: number;
  /** Render frame counter (increments on every draw, including dt = 0 frozen debug redraws) */
  renderFrameId: number;
  /** Backwards-compatible alias for simulationStepId */
  frameId: number;
  time: number;
  dt: number;
  state: Readonly<EnvironmentState>;
  cameraPos: THREE.Vector3;
  wave: WaveFrame;
}

export interface CoastalSegmentDescriptor {
  segmentId: number;
  rockIndex: number;
  rockId: string;
  x: number;
  z: number;
  nx: number;
  nz: number;
}

export interface CoastalSegmentSample {
  rockId: string;
  rockIndex: number;
  segmentId: number;
  stepId: number;
  simTime: number;
  pXZ: [number, number];
  nx: number;
  nz: number;
  eta: number;
  rise: number;
  impact: number;
  foamAdded: number;
  uFlowX: number;
  uFlowZ: number;
  wetReach: number;
  validWater: boolean;
}

export interface CoastalSegmentEventBatch {
  stepId: number;
  simTime: number;
  latencySteps: number;
  droppedEvents: number;
  asyncReadbackActive: boolean;
  segments: CoastalSegmentSample[];
}

export interface CoastOutputs {
  waves: THREE.Texture | null;
  irradiance: THREE.Texture | null;
  surface: THREE.Texture;
  prevSurface: THREE.Texture;
  riseState: THREE.Texture;
  flowImpact: THREE.Texture;
  rockFoam: THREE.Texture;
  wetMemory: THREE.Texture;
  rockSdfAtlas: THREE.Texture;
  latestEventBatch: CoastalSegmentEventBatch | null;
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
  /** Waterline rise rate d(eta)/dt (m/s) when > -990; set <= -990 to compute rise dynamically from surfaceCurr - surfacePrev */
  rise: number;
}

export interface CoastGpuTimer {
  beginGpuPass(pass: 'coastSurface' | 'coastFlow' | 'coastWetSpray'): void;
  endGpuPass(pass: 'coastSurface' | 'coastFlow' | 'coastWetSpray'): void;
}

interface AsyncPboSlot {
  pbo: WebGLBuffer;
  sync: WebGLSync | null;
  stepId: number;
  simTime: number;
  pending: boolean;
}

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Pass 1: Top-down world-space projection of the actual displaced ocean mesh into the local coastal RT.
// Uses the exact same evaluateOceanWaves() and cameraPos attenuation as ocean.vert.glsl, plus previous-frame
// FFT displacement differencing at the same rest coordinate so High-quality spectral velocity is preserved!
const COAST_SURFACE_VERT = /* glsl */ `
  #define MAX_WAVES ${MAX_GERSTNER_WAVES}
  ${noiseGlsl}
  ${breakersGlsl}
  ${wavesGlsl}

  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform float uMacroOn;
  uniform sampler2D uResponse;
  uniform vec2 uWindDir;
  uniform float uWindSpeed;
  uniform vec2 uCoastBoundsMin;
  uniform vec2 uCoastBoundsSize;
  uniform sampler2D uFftPrevDisp0;
  uniform sampler2D uFftPrevDisp1;
  uniform float uFftVelDt;
  uniform float uUseFftVelocity;

  varying float vEta;
  varying vec2 vUin;

  void main() {
    vec2 restXZ = position.xz;
    float camDist = length(restXZ - uCameraPos.xz);

    WaveSample wsNow = evaluateOceanWaves(restXZ, uTime, camDist);
    vec2 pXZ = restXZ + wsNow.displacement.xz * uMacroOn;
    vec2 q = (pXZ - uCoastBoundsMin) / uCoastBoundsSize;
    float eta = (wsNow.displacement.y + texture2D(uResponse, q).r) * uMacroOn;

    // Differentiate at fixed rest coordinates. The previous displacement must
    // share the ocean's rotated second cascade, envelope and compression limiter.
    // Slopes are only used for normals, never for horizontal displacement.
    bool hasHistory = uUseFft > 0.5 && uUseFftVelocity > 0.5 && uFftVelDt > 0.0005;
    float dt = hasHistory ? uFftVelDt : 0.04;
    vec2 previousXZ;
    if (hasHistory) {
      previousXZ = evaluateOceanWavesAt(restXZ, uTime - dt, camDist,
        uFftPrevDisp0, uFftPrevDisp1).displacement.xz;
    } else {
      previousXZ = evaluateOceanWaves(restXZ, uTime - dt, camDist).displacement.xz;
    }
    vec2 velWave = (wsNow.displacement.xz - previousXZ) * (uMacroOn / dt);

    // Add physical surface wind drift and shallow swash velocity (strictly 0 when wind=0 & macro=0)
    float restDepth = getRestWaterDepth(restXZ);
    vec2 velWind = uWindDir * (uWindSpeed * 0.052);
    float swashZone = 1.0 - smoothstep(0.0, 3.2, restDepth);
    float surge = swashPulse(restXZ,getShorelineDistance(restXZ),uTime,uWaveHeight).y;
    vec2 velSwash = vec2(0.0, surge * 0.72 * swashZone * uMacroOn);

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

// Synthetic pulse / still-water test override pass (used ONLY during deterministic A04 / 120Hz tests)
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

// Pass 1.5: High-Hz Time-Constant Filtered Signed Waterline Rise Rate d(eta)/dt (Section 3.2)
// Uses actual positive uDelta (guarded by 1e-4, NEVER clamped to 1/60) + exponential EMA tau=0.045s
// so 30/60/120 Hz produce identical rise rates on linear ramps and capture signed recession (< 0)!
const COAST_RISE_FRAG = /* glsl */ `
  precision highp float;
  ${coastSdfGlsl}

  uniform sampler2D uSurfaceCurr;
  uniform sampler2D uSurfacePrev;
  uniform sampler2D uPrevRise;
  uniform float uDelta;
  uniform float uColdStart;
  uniform float uPulseOverrideRise;
  uniform float uPulseRise;

  varying vec2 vUv;

  void main() {
    vec4 surfNow = decodeCoastSurface(texture2D(uSurfaceCurr, vUv));
    vec4 surfPrev = decodeCoastSurface(texture2D(uSurfacePrev, vUv));
    vec4 prevState = decodeCoastRise(texture2D(uPrevRise, vUv));

    float valid = step(0.5, surfNow.a) * step(0.5, surfPrev.a);
    if (uColdStart > 0.5 || valid < 0.5) {
      gl_FragColor = encodeCoastRise(0.0, 0.0, 0.0, valid);
      return;
    }

    float dt = max(uDelta, 0.0001);
    float rawRise = uPulseOverrideRise > 0.5
      ? uPulseRise
      : clamp((surfNow.r - surfPrev.r) / dt, -2.4, 2.4);

    // Exponential time-constant filter (tau = 0.045s); initialize directly to rawRise on first active step
    float tauRise = 0.045;
    float alpha = 1.0 - exp(-dt / tauRise);
    float filtered = prevState.b > 0.5
      ? mix(prevState.r, rawRise, alpha)
      : rawRise;

    gl_FragColor = encodeCoastRise(clamp(filtered, -2.4, 2.4), clamp(rawRise, -2.4, 2.4), 1.0, valid);
  }
`;

// Pass 2: Contact Impact I, Tangential Deflection & Counter-Rotating Leeward Vortex Field
const COAST_FLOW_FRAG = /* glsl */ `
  precision highp float;
  ${noiseGlsl}
  ${coastSdfGlsl}

  uniform sampler2D uSurfaceCurr;
  uniform sampler2D uRiseState;
  uniform vec4 uRocks[4];
  uniform vec2 uCoastTexel;
  uniform float uColdStart;
  uniform float uEnableContact;
  uniform float uEnableFlow;
  uniform float uPauseInjection;
  uniform float uImpactThreshold;
  uniform float uImpactBandwidth;
  uniform float uWakeStrength;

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
    vec4 riseInfo = decodeCoastRise(texture2D(uRiseState, vUv));

    float validSurf = step(0.5, surfNow.a);
    float etaNow = surfNow.r;
    vec2 uIn = surfNow.gb;

    float seabedY = getSeabedHeightLocal(p);
    float waterDepth = etaNow - seabedY;
    float d = sampleRockSdf(p, etaNow);
    float hGrid = max(uCoastBoundsSize.x * uCoastTexel.x, uCoastBoundsSize.y * uCoastTexel.y);

    // Valid water strictly requires: ocean mesh coverage + positive depth over seabed + outside solid rock at height eta
    float validWater = validSurf * step(0.015, waterDepth) * step(0.0, d);

    if (validWater < 0.5) {
      gl_FragColor = encodeCoastFlow(vec2(0.0), 0.0, 0.0);
      return;
    }

    // 1. Physical Incident Impact Trigger (unified GPU source of truth for BOTH Foam & RockSplash!)
    float bandWidth = max(uImpactBandwidth * 1.45, 2.5 * hGrid);
    // Outside both impact and wall bands all normal-dependent weights vanish.
    vec3 nInfo = d < max(1.15, bandWidth)
      ? sampleRockSdfNormal(p, etaNow, max(hGrid, 0.05)) : vec3(0.0);
    vec2 n = nInfo.xy;
    float gradValid = step(0.15, nInfo.z);
    float band = (1.0 - smoothstep(0.0, bandWidth, d));
    float vIn = max(0.0, -dot(uIn, n));
    float rise = (uColdStart > 0.5 || riseInfo.a < 0.5) ? 0.0 : max(0.0, riseInfo.r);

    float hit = smoothstep(uImpactThreshold, uImpactThreshold + 0.52, vIn);
    float up = smoothstep(0.015, 0.34, rise);
    float impact = validWater * gradValid * band * hit * (0.34 + 0.66 * up);
    if (uEnableContact < 0.5 || uPauseInjection > 0.5 || uColdStart > 0.5) {
      impact = 0.0;
    }

    // 2. Deflected Flow Around Actual Rock Contour + Leeward Counter-Rotating Vortices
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

      // Per-rock leeward deceleration + dual counter-rotating vortex cores
      if (uWakeStrength > 0.01) {
        vec2 flowPerp = vec2(-flowDir.y, flowDir.x);
        for (int i = 0; i < 4; i++) {
          float rRad = uRocks[i].z;
          if (rRad <= 0.01) continue;

          vec2 rel = p - uRocks[i].xy;
          float along = dot(rel, flowDir);
          float across = dot(rel, flowPerp);
          if (along < -0.25 * rRad || along > 3.6 * rRad || abs(across) > 2.4 * rRad) {
            continue;
          }

          if (sampleRockSdf(uRocks[i].xy, etaNow) > 0.05) continue;
          float leeBack = smoothstep(0.0, 0.75 * rRad, along) * (1.0 - smoothstep(1.2 * rRad, 3.2 * rRad, along));
          float centerShadow = 1.0 - smoothstep(0.0, 0.78 * rRad, abs(across));
          uFlow *= mix(1.0, 0.36, leeBack * centerShadow * min(1.0, uWakeStrength));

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

// Pass 3: Local Rock Foam Advection (water-only backtrace), Exponential Decay & Injection
// Includes deterministic spatio-temporal IGN dithering on RGBA8 fallback so 30/60/120 Hz decay never stalls!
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
  uniform float uStepId;
  uniform float uClear;
  uniform float uPauseInjection;
  uniform float uDisableDiffusion;
  uniform float uFoamLifetime;
  uniform float uFreshDuration;
  uniform float uMatureDuration;
  uniform float uInjectRate;

  varying vec2 vUv;

  // Deterministic interleaved gradient noise in [0, 1) keyed by pixel + simulationStepId
  float ignDither(vec2 fragXY, float stepId) {
    vec2 p = fragXY + vec2(mod(stepId * 5.588238, 1024.0), mod(stepId * 3.719213, 1024.0));
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  float quantizeDecay8Bit(float val, float prevVal, float rng) {
    if (val <= 0.0001) return 0.0;
    // Unbiased stochastic rounding: E[round(val*255 + (U - 0.5)) / 255] == val across 30/60/120 Hz!
    float dither = (rng - 0.5) / 255.0;
    float outV = val + dither;
    // Never let random dither push a purely decaying value ABOVE its previous quantized level
    if (val < prevVal) {
      outV = min(outV, prevVal);
    }
    return clamp(outV, 0.0, 1.0);
  }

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

    vec2 prevSurfP = backtraceWaterSafe(p, uFlow, dt, eta, hGrid);
    vec4 advSurf = sampleFoamWaterOnly(prevSurfP, eta);

    vec2 prevBubP = backtraceWaterSafe(p, uFlow * 0.65, dt, eta, hGrid);
    float advBub = sampleFoamWaterOnly(prevBubP, eta).b;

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

    float tauSurf = max(0.5, uFoamLifetime);
    float tauThick = max(0.4, tauSurf * 0.62);
    float tauBub = max(0.6, tauSurf * 1.28);

    float oldDensity = advSurf.r * exp(-dt / tauSurf);
    float oldThick = advSurf.a * exp(-dt / tauThick);
    float oldBub = advBub * exp(-dt / tauBub);
    float ageSpan = max(0.8, uFreshDuration + uMatureDuration);
    float oldFresh = max(0.0, advSurf.g - dt / ageSpan);

    float s = 1.0 - exp(-uInjectRate * impact * dt);
    float nextDensity = clamp(oldDensity + (1.0 - oldDensity) * s, 0.0, 1.0);
    float addedD = max(0.0, nextDensity - oldDensity);
    float freshBlend = clamp(addedD / max(nextDensity, 0.001), 0.0, 1.0);
    float nextFresh = nextDensity > 0.004 ? clamp(mix(oldFresh, 1.0, freshBlend), 0.0, 1.0) : 0.0;

    float sBub = 1.0 - exp(-uInjectRate * 1.15 * impact * dt);
    float nextBub = clamp(oldBub + (1.0 - oldBub) * sBub, 0.0, 1.0);

    float sThick = 1.0 - exp(-uInjectRate * 1.25 * impact * dt);
    float nextThick = clamp(oldThick + (1.0 - oldThick) * sThick, 0.0, 1.0);

    // Deterministic spatio-temporal stochastic dithering on RGBA8 fallback (eliminates 8-bit plateau stalls!)
    if (uCoastEncoded > 0.5) {
      float r0 = ignDither(gl_FragCoord.xy, uStepId);
      float r1 = ignDither(gl_FragCoord.xy + vec2(17.0, 31.0), uStepId);
      float r2 = ignDither(gl_FragCoord.xy + vec2(43.0, 11.0), uStepId);
      nextDensity = quantizeDecay8Bit(nextDensity, advSurf.r, r0);
      nextBub = quantizeDecay8Bit(nextBub, advBub, r1);
      nextThick = quantizeDecay8Bit(nextThick, advSurf.a, r2);
      if (nextDensity <= 0.002) nextFresh = 0.0;
    }

    gl_FragColor = vec4(nextDensity, nextFresh, nextBub, nextThick);
  }
`;

// Pass 4: Persistent Rock Wetness Memory
const COAST_WET_FRAG = /* glsl */ `
  precision highp float;
  ${coastSdfGlsl}

  uniform sampler2D uPrevWet;
  uniform sampler2D uSurfaceCurr;
  uniform sampler2D uFlowImpact;
  uniform sampler2D uRockFoam;
  uniform vec2 uCoastTexel;
  uniform float uDelta;
  uniform float uStepId;
  uniform float uClear;
  uniform float uWaveHeight;
  uniform float uWetDryTime;
  uniform float uPauseInjection;

  varying vec2 vUv;

  float ignDitherWet(vec2 fragXY, float stepId) {
    vec2 p = fragXY + vec2(mod(stepId * 7.131, 1024.0), mod(stepId * 2.917, 1024.0));
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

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

    float splashReach = mix(0.10, 0.44, clamp(uWaveHeight / 2.25, 0.0, 1.0));
    float instantReach = eta + impact * splashReach;

    float prevReach = prev.r;
    float prevHumid = prev.g;
    float prevImpMem = prev.b;
    float prevCrevMem = prev.a;

    float tauDry = max(1.5, uWetDryTime);
    float decayedHumid = prevHumid * exp(-dt / tauDry);
    if (uCoastEncoded > 0.5 && decayedHumid > 0.0001 && decayedHumid < prevHumid) {
      float rng = ignDitherWet(gl_FragCoord.xy, uStepId);
      decayedHumid = clamp(min(prevHumid, decayedHumid + (rng - 0.5) / 255.0), 0.0, 1.0);
    }

    float nextReach = prevReach;
    float nextHumid = decayedHumid;

    if (surfAdj.a > 0.5) {
      if (instantReach >= prevReach - 0.015) {
        nextReach = max(prevReach, instantReach);
        nextHumid = 1.0;
      } else {
        float relaxRate = dt / (tauDry * 1.45);
        nextReach = mix(prevReach, max(eta, prevReach - 0.25), clamp(relaxRate * (1.0 - decayedHumid * 0.65), 0.0, 0.25));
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

// Pass 5 (V4.2.1): Compact 64x2 GPU Contour Segment Event Summary
// Samples the ACTUAL GPU coastal fields at up to 64 waterline contour segments across all 4 rocks so
// Foam & RockSplash share ONE authoritative GPU trigger basis with zero full-RT readback!
const COAST_EVENT_SUMMARY_FRAG = /* glsl */ `
  precision highp float;
  ${coastSdfGlsl}

  uniform sampler2D uSegmentLookupTex; // 64x1 RGBA Float: (x, z, nx, nz)
  uniform float uActiveSegmentCount;
  uniform sampler2D uSurfaceCurr;
  uniform sampler2D uRiseState;
  uniform sampler2D uFlowImpact;
  uniform sampler2D uRockFoamCurr;
  uniform sampler2D uRockFoamPrev;
  uniform sampler2D uWetMemory;
  uniform vec2 uCoastTexel;
  uniform float uImpactBandwidth;

  varying vec2 vUv;

  void main() {
    float segIdx = floor(vUv.x * ${MAX_COAST_EVENT_SEGMENTS.toFixed(1)});
    bool isRow1 = vUv.y >= 0.5;
    if (segIdx >= uActiveSegmentCount) {
      gl_FragColor = vec4(0.0);
      return;
    }

    float segU = (segIdx + 0.5) / ${MAX_COAST_EVENT_SEGMENTS.toFixed(1)};
    vec4 seg = texture2D(uSegmentLookupTex, vec2(segU, 0.5));
    vec2 baseP = seg.xy;
    vec2 n = seg.zw;
    float hGrid = max(uCoastBoundsSize.x * uCoastTexel.x, uCoastBoundsSize.y * uCoastTexel.y);

    // Probe water-side point right outside rock contour at current live elevation eta
    vec2 probeP = baseP + n * max(0.06, 0.8 * hGrid);
    vec2 uv = clamp(worldXZToCoastUv(probeP), 0.001, 0.999);
    vec4 surf = decodeCoastSurface(texture2D(uSurfaceCurr, uv));
    float eta = surf.a > 0.5 ? surf.r : -0.35;

    // Re-adjust probe outward if rock flared wider at lower eta, or inward if rock narrowed at higher eta
    float d = sampleRockSdf(probeP, eta);
    if (d < 0.02 && d > -0.65) {
      probeP = probeP + n * (abs(d) + max(0.06, 0.9 * hGrid));
      uv = clamp(worldXZToCoastUv(probeP), 0.001, 0.999);
      surf = decodeCoastSurface(texture2D(uSurfaceCurr, uv));
      eta = surf.a > 0.5 ? surf.r : eta;
      d = sampleRockSdf(probeP, eta);
    } else if (d > max(0.18, uImpactBandwidth) && d < 0.85) {
      vec2 innerP = probeP - n * (d - max(0.06, 0.8 * hGrid));
      if (sampleRockSdf(innerP, eta) >= 0.0) {
        probeP = innerP;
        uv = clamp(worldXZToCoastUv(probeP), 0.001, 0.999);
        surf = decodeCoastSurface(texture2D(uSurfaceCurr, uv));
        eta = surf.a > 0.5 ? surf.r : eta;
        d = sampleRockSdf(probeP, eta);
      }
    }

    vec4 riseInfo = decodeCoastRise(texture2D(uRiseState, uv));
    vec4 flow = decodeCoastFlow(texture2D(uFlowImpact, uv));
    vec4 foamCurr = texture2D(uRockFoamCurr, uv);
    vec4 foamPrev = texture2D(uRockFoamPrev, uv);
    vec4 wet = decodeCoastWet(texture2D(uWetMemory, uv));

    // Also sample slightly inside rock along -n for rock-wall wetness reach
    vec2 wallUv = clamp(worldXZToCoastUv(baseP - n * max(0.04, 0.5 * hGrid)), 0.001, 0.999);
    vec4 wetWall = decodeCoastWet(texture2D(uWetMemory, wallUv));
    float wetReach = max(wet.r, wetWall.r);

    // If wave completely overtops low rock (d exceeds impact band), there is no rock wall contact
    float maxContactD = max(0.32, uImpactBandwidth * 1.65);
    float inBand = step(0.0, d) * step(d, maxContactD);
    float validWater = flow.a * surf.a * inBand;
    float signedRise = riseInfo.a > 0.5 ? riseInfo.r : 0.0;
    float impact = validWater > 0.5 ? flow.b : 0.0;
    float foamAdded = validWater > 0.5 ? max(0.0, foamCurr.r - foamPrev.r) : 0.0;

    if (!isRow1) {
      if (uCoastEncoded < 0.5) {
        gl_FragColor = vec4(eta, signedRise, impact, foamAdded);
      } else {
        gl_FragColor = vec4(
          clamp(0.5 + eta / 6.0, 0.0, 1.0),
          clamp(0.5 + signedRise / 5.0, 0.0, 1.0),
          clamp(impact, 0.0, 1.0),
          clamp(foamAdded, 0.0, 1.0)
        );
      }
    } else {
      if (uCoastEncoded < 0.5) {
        gl_FragColor = vec4(flow.r, flow.g, wetReach, validWater);
      } else {
        gl_FragColor = vec4(
          clamp(0.5 + flow.r / 12.0, 0.0, 1.0),
          clamp(0.5 + flow.g / 12.0, 0.0, 1.0),
          clamp((wetReach + 1.5) / 4.0, 0.0, 1.0),
          clamp(validWater, 0.0, 1.0)
        );
      }
    }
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

  private readonly response = new CoastResponse();
  private readonly supportsFloatRT: boolean;
  private readonly rtType: THREE.TextureDataType;
  private sdf: RockDistanceField;

  private surfaceCurrRT: THREE.WebGLRenderTarget;
  private surfacePrevRT: THREE.WebGLRenderTarget;
  private risePingRT: THREE.WebGLRenderTarget;
  private risePongRT: THREE.WebGLRenderTarget;
  private flowImpactRT: THREE.WebGLRenderTarget;
  private rockFoamPingRT: THREE.WebGLRenderTarget;
  private rockFoamPongRT: THREE.WebGLRenderTarget;
  private wetPingRT: THREE.WebGLRenderTarget;
  private wetPongRT: THREE.WebGLRenderTarget;
  private eventSummaryRT: THREE.WebGLRenderTarget;

  private readonly surfaceScene: THREE.Scene;
  private readonly surfaceCamera: THREE.OrthographicCamera;
  private readonly surfaceMesh: THREE.Mesh;
  private readonly surfaceMat: THREE.ShaderMaterial;

  private readonly quadScene: THREE.Scene;
  private readonly quadCamera: THREE.OrthographicCamera;
  private readonly quadMesh: THREE.Mesh;

  private readonly syntheticSurfMat: THREE.ShaderMaterial;
  private readonly riseMat: THREE.ShaderMaterial;
  private readonly flowMat: THREE.ShaderMaterial;
  private readonly foamMat: THREE.ShaderMaterial;
  private readonly wetMat: THREE.ShaderMaterial;
  private readonly eventSummaryMat: THREE.ShaderMaterial;
  private readonly spotMat: THREE.ShaderMaterial;

  // Unified GPU segment descriptor table & async PBO ring
  private segmentDescriptors: CoastalSegmentDescriptor[] = [];
  private segmentLookupTex: THREE.DataTexture;
  private pboSlots: AsyncPboSlot[] = [];
  private pboWriteIdx = 0;
  private pboInitialized = false;
  private pboGl: WebGL2RenderingContext | null = null;
  private readonly pboReadBufF32 = new Float32Array(MAX_COAST_EVENT_SEGMENTS * 2 * 4);
  private readonly pboReadBufU8 = new Uint8Array(MAX_COAST_EVENT_SEGMENTS * 2 * 4);
  private latestEventBatch: CoastalSegmentEventBatch | null = null;
  private droppedEventCount = 0;
  private syncReadbackMode = false;

  private needsReset = true;
  private lastTime = -999;
  private lastSimStepId = -1;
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

  private mobileStepTolerance = 0;

  constructor(
    supportsFloatRT: boolean,
    profile: QualityProfile,
    sdf: RockDistanceField
  ) {
    this.supportsFloatRT = supportsFloatRT;
    this.mobileStepTolerance = profile.mobileLite ? .0005 : 0;
    this.response.resize(profile.coastGridX, profile.coastGridZ, supportsFloatRT);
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
    this.risePingRT = this.createRT(this.gridX, this.gridZ, false);
    this.risePongRT = this.createRT(this.gridX, this.gridZ, false);
    this.flowImpactRT = this.createRT(this.gridX, this.gridZ, false);
    this.rockFoamPingRT = this.createRT(this.gridX, this.gridZ, false);
    this.rockFoamPongRT = this.createRT(this.gridX, this.gridZ, false);
    this.wetPingRT = this.createRT(this.gridX, this.gridZ, false);
    this.wetPongRT = this.createRT(this.gridX, this.gridZ, false);
    this.eventSummaryRT = new THREE.WebGLRenderTarget(
      MAX_COAST_EVENT_SEGMENTS,
      2,
      {
        type: this.rtType,
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      }
    );

    this.segmentLookupTex = this.buildSegmentLookupTexture(sdf);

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
        uResponse: { value: null },
        uWindDir: { value: new THREE.Vector2(0.46, 0.88) },
        uWindSpeed: { value: 5.2 },
        uWaveHeight: { value: .82 },
        uWavesA: { value: dummyWaves },
        uWavesB: { value: dummyWaves },
        uWaveCount: { value: MAX_GERSTNER_WAVES },
        uUseFft: { value: 0 },
        uFftDisp0: { value: null },
        uFftSlope0: { value: null },
        uFftDisp1: { value: null },
        uFftSlope1: { value: null },
        uFftPrevDisp0: { value: null },
        uFftPrevDisp1: { value: null },
        uFftVelDt: { value: 0 },
        uUseFftVelocity: { value: 1.0 },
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

    this.riseMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COAST_RISE_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uSurfaceCurr: { value: null },
        uSurfacePrev: { value: null },
        uPrevRise: { value: null },
        uDelta: { value: 1 / 60 },
        uColdStart: { value: 1.0 },
        uPulseOverrideRise: { value: 0.0 },
        uPulseRise: { value: 0.0 },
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
        uRiseState: { value: null },
        uRocks: { value: this.rockUniforms },
        uCoastTexel: { value: this.texelVec },
        uColdStart: { value: 1.0 },
        uEnableContact: { value: 1.0 },
        uEnableFlow: { value: 1.0 },
        uPauseInjection: { value: 0.0 },
        uImpactThreshold: { value: 0.10 },
        uImpactBandwidth: { value: 0.24 },
        uWakeStrength: { value: 0.85 },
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
        uStepId: { value: 0 },
        uClear: { value: 0 },
        uPauseInjection: { value: 0 },
        uDisableDiffusion: { value: 0 },
        uFoamLifetime: { value: 3.4 },
        uFreshDuration: { value: 0.8 },
        uMatureDuration: { value: 2.6 },
        uInjectRate: { value: 11.5 },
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
        uStepId: { value: 0 },
        uClear: { value: 0 },
        uWaveHeight: { value: 0.82 },
        uWetDryTime: { value: 6.5 },
        uPauseInjection: { value: 0 },
      },
    });

    this.eventSummaryMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COAST_EVENT_SUMMARY_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        ...this.createSharedSdfUniforms(),
        uSegmentLookupTex: { value: this.segmentLookupTex },
        uActiveSegmentCount: { value: this.segmentDescriptors.length },
        uSurfaceCurr: { value: null },
        uRiseState: { value: null },
        uFlowImpact: { value: null },
        uRockFoamCurr: { value: null },
        uRockFoamPrev: { value: null },
        uWetMemory: { value: null },
        uCoastTexel: { value: this.texelVec },
        uImpactBandwidth: { value: 0.24 },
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

  private buildSegmentLookupTexture(sdf: RockDistanceField): THREE.DataTexture {
    const raw = sdf.contourCandidates;
    const perRockBuckets: Array<typeof raw> = COASTAL_ROCKS.map(() => []);
    for (const c of raw) {
      if (c.rockIndex >= 0 && c.rockIndex < perRockBuckets.length) {
        perRockBuckets[c.rockIndex].push(c);
      }
    }

    const picked: CoastalSegmentDescriptor[] = [];
    const quotaPerRock = Math.floor(
      MAX_COAST_EVENT_SEGMENTS / Math.max(1, COASTAL_ROCKS.length)
    );

    for (let rIdx = 0; rIdx < COASTAL_ROCKS.length; rIdx++) {
      const rock = COASTAL_ROCKS[rIdx];
      const bucket = perRockBuckets[rIdx];
      if (bucket.length === 0) continue;
      // Sort azimuthally around rock center so segments wrap evenly around the entire perimeter
      bucket.sort(
        (a, b) =>
          Math.atan2(a.z - rock.z, a.x - rock.x) -
          Math.atan2(b.z - rock.z, b.x - rock.x)
      );
      const count = Math.min(quotaPerRock, bucket.length);
      for (let i = 0; i < count; i++) {
        const idx = Math.floor((i * bucket.length) / count);
        const c = bucket[idx];
        picked.push({
          segmentId: picked.length,
          rockIndex: rIdx,
          rockId: rock.id,
          x: c.x,
          z: c.z,
          nx: c.nx,
          nz: c.nz,
        });
      }
    }

    this.segmentDescriptors = picked;
    const data = new Float32Array(MAX_COAST_EVENT_SEGMENTS * 4);
    for (let i = 0; i < picked.length; i++) {
      data[i * 4 + 0] = picked[i].x;
      data[i * 4 + 1] = picked[i].z;
      data[i * 4 + 2] = picked[i].nx;
      data[i * 4 + 3] = picked[i].nz;
    }

    const tex = new THREE.DataTexture(
      data,
      MAX_COAST_EVENT_SEGMENTS,
      1,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  public get segments(): readonly CoastalSegmentDescriptor[] {
    return this.segmentDescriptors;
  }

  public setSyncSegmentReadback(enabled: boolean): void {
    this.syncReadbackMode = enabled;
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
      waves: this.response.waves,
      irradiance: this.response.irradiance,
      surface: this.surfaceCurrRT.texture,
      prevSurface: this.surfacePrevRT.texture,
      riseState: this.risePingRT.texture,
      flowImpact: this.flowImpactRT.texture,
      rockFoam: this.rockFoamPingRT.texture,
      wetMemory: this.wetPingRT.texture,
      rockSdfAtlas: this.sdf.texture,
      latestEventBatch: this.latestEventBatch,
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
    // 9 full-grid RGBA RTs (surface x2 + depth x2, rise x2, flow x1, rockFoam x2, wetMemory x2) + tiny 64x2 eventSummary RT
    const colorBytes = 9 * pixels * bpp + MAX_COAST_EVENT_SEGMENTS * 2 * bpp;
    const depthBytes = 2 * pixels * 4;
    const cm = Math.round((COAST_BOUNDS.sizeX * 100) / this.gridX);
    return {
      renderTargets: this.response.waves ? 13 : 10,
      rtBytes: colorBytes + depthBytes + this.response.bytes,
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
    this.lastSimStepId = -1;
    this.latestEventBatch = null;
    this.droppedEventCount = 0;
    this.clearPendingPbos();
  }

  private clearPendingPbos(): void {
    if (!this.pboGl) return;
    for (const slot of this.pboSlots) {
      if (slot.sync) {
        this.pboGl.deleteSync(slot.sync);
        slot.sync = null;
      }
      slot.pending = false;
    }
  }

  private ensurePboRing(gl: WebGL2RenderingContext): void {
    if (this.pboInitialized && this.pboGl === gl) return;
    this.disposePbos();
    this.pboGl = gl;
    for (let i = 0; i < 3; i++) {
      const pbo = gl.createBuffer();
      if (!pbo) continue;
      this.pboSlots.push({
        pbo,
        sync: null,
        stepId: -1,
        simTime: 0,
        pending: false,
      });
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.pboInitialized = true;
  }

  private disposePbos(): void {
    if (this.pboGl) {
      for (const slot of this.pboSlots) {
        if (slot.sync) this.pboGl.deleteSync(slot.sync);
        this.pboGl.deleteBuffer(slot.pbo);
      }
    }
    this.pboSlots = [];
    this.pboWriteIdx = 0;
    this.pboInitialized = false;
    this.pboGl = null;
  }

  private decodeSummaryBufferToBatch(
    stepId: number,
    simTime: number,
    currentStepId: number,
    asyncActive: boolean
  ): CoastalSegmentEventBatch {
    const n = this.segmentDescriptors.length;
    const rowStride = MAX_COAST_EVENT_SEGMENTS * 4;
    const samples: CoastalSegmentSample[] = new Array(n);

    for (let i = 0; i < n; i++) {
      const desc = this.segmentDescriptors[i];
      const o0 = i * 4;
      const o1 = rowStride + i * 4;

      let eta: number;
      let rise: number;
      let impact: number;
      let foamAdded: number;
      let uFlowX: number;
      let uFlowZ: number;
      let wetReach: number;
      let validWaterF: number;

      if (this.supportsFloatRT) {
        eta = this.pboReadBufF32[o0 + 0];
        rise = this.pboReadBufF32[o0 + 1];
        impact = this.pboReadBufF32[o0 + 2];
        foamAdded = this.pboReadBufF32[o0 + 3];

        uFlowX = this.pboReadBufF32[o1 + 0];
        uFlowZ = this.pboReadBufF32[o1 + 1];
        wetReach = this.pboReadBufF32[o1 + 2];
        validWaterF = this.pboReadBufF32[o1 + 3];
      } else {
        eta = (this.pboReadBufU8[o0 + 0] / 255.0 - 0.5) * 6.0;
        rise = (this.pboReadBufU8[o0 + 1] / 255.0 - 0.5) * 5.0;
        impact = this.pboReadBufU8[o0 + 2] / 255.0;
        foamAdded = this.pboReadBufU8[o0 + 3] / 255.0;

        uFlowX = (this.pboReadBufU8[o1 + 0] / 255.0 - 0.5) * 12.0;
        uFlowZ = (this.pboReadBufU8[o1 + 1] / 255.0 - 0.5) * 12.0;
        wetReach = (this.pboReadBufU8[o1 + 2] / 255.0) * 4.0 - 1.5;
        validWaterF = this.pboReadBufU8[o1 + 3] / 255.0;
      }

      samples[i] = {
        rockId: desc.rockId,
        rockIndex: desc.rockIndex,
        segmentId: desc.segmentId,
        stepId,
        simTime,
        pXZ: [desc.x, desc.z],
        nx: desc.nx,
        nz: desc.nz,
        eta: Number.isFinite(eta) ? eta : 0,
        rise: Number.isFinite(rise) ? rise : 0,
        impact: Number.isFinite(impact) ? Math.max(0, Math.min(1, impact)) : 0,
        foamAdded: Number.isFinite(foamAdded) ? Math.max(0, foamAdded) : 0,
        uFlowX: Number.isFinite(uFlowX) ? uFlowX : 0,
        uFlowZ: Number.isFinite(uFlowZ) ? uFlowZ : 0,
        wetReach: Number.isFinite(wetReach) ? wetReach : -0.35,
        validWater: validWaterF > 0.5,
      };
    }

    return {
      stepId,
      simTime,
      latencySteps: Math.max(0, currentStepId - stepId),
      droppedEvents: this.droppedEventCount,
      asyncReadbackActive: asyncActive,
      segments: samples,
    };
  }

  warmup(r:THREE.WebGLRenderer){
    r.compile(this.surfaceScene,this.surfaceCamera);
    const original=this.quadMesh.material;
    for(const mat of [this.riseMat,this.flowMat,this.foamMat,this.wetMat,this.eventSummaryMat]){
      this.quadMesh.material=mat;
      r.compile(this.quadScene,this.quadCamera);
    }
    this.quadMesh.material=original;
  }

  private runEventSummaryAndReadback(
    renderer: THREE.WebGLRenderer,
    frame: CoastFrame,
    prevFoamTex: THREE.Texture
  ): void {
    const eu = this.eventSummaryMat.uniforms;
    eu.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    eu.uRiseState.value = this.risePingRT.texture;
    eu.uFlowImpact.value = this.flowImpactRT.texture;
    eu.uRockFoamCurr.value = this.rockFoamPingRT.texture;
    eu.uRockFoamPrev.value = prevFoamTex;
    eu.uWetMemory.value = this.wetPingRT.texture;
    eu.uImpactBandwidth.value = frame.state.coastImpactBandwidth;

    this.quadMesh.material = this.eventSummaryMat;
    renderer.setRenderTarget(this.eventSummaryRT);
    renderer.render(this.quadScene, this.quadCamera);

    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      return;
    }

    const readType = this.supportsFloatRT ? gl.FLOAT : gl.UNSIGNED_BYTE;

    // Deterministic capture/test mode: tiny 64x2 (2 KB) immediate readback -> 0-step latency
    if (this.syncReadbackMode) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (this.supportsFloatRT) {
        gl.readPixels(
          0,
          0,
          MAX_COAST_EVENT_SEGMENTS,
          2,
          gl.RGBA,
          readType,
          this.pboReadBufF32
        );
      } else {
        gl.readPixels(
          0,
          0,
          MAX_COAST_EVENT_SEGMENTS,
          2,
          gl.RGBA,
          readType,
          this.pboReadBufU8
        );
      }
      this.latestEventBatch = this.decodeSummaryBufferToBatch(
        frame.simulationStepId,
        frame.time,
        frame.simulationStepId,
        false
      );
      return;
    }

    // Live rendering mode: strictly non-blocking 3-slot async PBO ring (1-2 step latency, zero stall!)
    this.ensurePboRing(gl);
    if (this.pboSlots.length === 0) return;

    // 1. Poll any completed PBO slots without blocking (timeout = 0ns); keep only the freshest non-stale batch
    let bestSlot: AsyncPboSlot | null = null;
    const discardedSignaled: AsyncPboSlot[] = [];
    for (const slot of this.pboSlots) {
      if (!slot.pending || !slot.sync) continue;
      const status = gl.getSyncParameter(slot.sync, gl.SYNC_STATUS);
      if (status === gl.SIGNALED) {
        gl.deleteSync(slot.sync);
        slot.sync = null;
        slot.pending = false;

        if (!bestSlot || slot.stepId > bestSlot.stepId) {
          if (bestSlot) {
            this.droppedEventCount++;
            discardedSignaled.push(bestSlot);
          }
          bestSlot = slot;
        } else {
          this.droppedEventCount++;
          discardedSignaled.push(slot);
        }
      } else if (frame.simulationStepId - slot.stepId > 12) {
        // Expire only truly hung PBOs (>12 steps) so transient GPU spikes never livelock the 3-slot ring
        gl.deleteSync(slot.sync);
        slot.sync = null;
        slot.pending = false;
        this.droppedEventCount++;
      }
    }

    // Consume Chromium's already-signaled 2KB shadow buffer on discarded slots so zero WebGL performance warnings fire
    for (const stale of discardedSignaled) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, stale.pbo);
      if (this.supportsFloatRT) {
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pboReadBufF32);
      } else {
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pboReadBufU8);
      }
    }

    if (bestSlot) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, bestSlot.pbo);
      if (this.supportsFloatRT) {
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pboReadBufF32);
      } else {
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pboReadBufU8);
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.latestEventBatch = this.decodeSummaryBufferToBatch(
        bestSlot.stepId,
        bestSlot.simTime,
        frame.simulationStepId,
        true
      );
    } else if (discardedSignaled.length > 0) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    }

    // 2. Kick off async readPixels into next free PBO slot
    const slot = this.pboSlots[this.pboWriteIdx];
    this.pboWriteIdx = (this.pboWriteIdx + 1) % this.pboSlots.length;
    if (!slot.pending) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
      // Recycle the backing store independently of pending driver shadow copies.
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.supportsFloatRT ?
        this.pboReadBufF32.byteLength : this.pboReadBufU8.byteLength, gl.STREAM_READ);
      gl.readPixels(0, 0, MAX_COAST_EVENT_SEGMENTS, 2, gl.RGBA, readType, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      slot.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      slot.stepId = frame.simulationStepId;
      slot.simTime = frame.time;
      slot.pending = true;
    } else {
      this.droppedEventCount++;
    }
  }

  public applyQuality(profile: QualityProfile, newSdf: RockDistanceField): void {
    this.mobileStepTolerance = profile.mobileLite ? .0005 : 0;
    this.sdf = newSdf;
    const sizeChanged =
      this.gridX !== profile.coastGridX || this.gridZ !== profile.coastGridZ;
    if (sizeChanged) this.response.resize(profile.coastGridX, profile.coastGridZ, this.supportsFloatRT);
    this.gridX = profile.coastGridX;
    this.gridZ = profile.coastGridZ;
    this.syncSdfUniformVectors();

    this.segmentLookupTex.dispose();
    this.segmentLookupTex = this.buildSegmentLookupTexture(newSdf);
    this.eventSummaryMat.uniforms.uSegmentLookupTex.value = this.segmentLookupTex;
    this.eventSummaryMat.uniforms.uActiveSegmentCount.value =
      this.segmentDescriptors.length;

    const mats = [
      this.surfaceMat,
      this.syntheticSurfMat,
      this.riseMat,
      this.flowMat,
      this.foamMat,
      this.wetMat,
      this.eventSummaryMat,
      this.spotMat,
    ];
    for (const m of mats) {
      m.uniforms.uRockSdfAtlas.value = this.sdf.texture;
    }

    if (sizeChanged) {
      this.surfaceCurrRT.dispose();
      this.surfacePrevRT.dispose();
      this.risePingRT.dispose();
      this.risePongRT.dispose();
      this.flowImpactRT.dispose();
      this.rockFoamPingRT.dispose();
      this.rockFoamPongRT.dispose();
      this.wetPingRT.dispose();
      this.wetPongRT.dispose();

      this.surfaceCurrRT = this.createRT(this.gridX, this.gridZ, true);
      this.surfacePrevRT = this.createRT(this.gridX, this.gridZ, true);
      this.risePingRT = this.createRT(this.gridX, this.gridZ, false);
      this.risePongRT = this.createRT(this.gridX, this.gridZ, false);
      this.flowImpactRT = this.createRT(this.gridX, this.gridZ, false);
      this.rockFoamPingRT = this.createRT(this.gridX, this.gridZ, false);
      this.rockFoamPongRT = this.createRT(this.gridX, this.gridZ, false);
      this.wetPingRT = this.createRT(this.gridX, this.gridZ, false);
      this.wetPongRT = this.createRT(this.gridX, this.gridZ, false);
    }

    this.reset('quality');
  }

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

  public readRenderTargetForTest(
    renderer: THREE.WebGLRenderer,
    which: 'surface' | 'rise' | 'flowImpact' | 'rockFoam' | 'wetMemory'
  ): { width: number; height: number; data: Float32Array } {
    const rt =
      which === 'surface'
        ? this.surfaceCurrRT
        : which === 'rise'
        ? this.risePingRT
        : which === 'flowImpact'
        ? this.flowImpactRT
        : which === 'rockFoam'
        ? this.rockFoamPingRT
        : this.wetPingRT;
    const w = rt.width;
    const h = rt.height;
    const out = new Float32Array(w * h * 4);
    if (this.supportsFloatRT) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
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

  /**
   * Computes a deterministic FNV-1a-like float digest of a coastal RT for freeze-frame invariance checks (Section 3.2).
   */
  public computeTextureChecksumForTest(
    renderer: THREE.WebGLRenderer,
    which: 'surface' | 'rise' | 'flowImpact' | 'rockFoam' | 'wetMemory'
  ): string {
    const { data } = this.readRenderTargetForTest(renderer, which);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < data.length; i += 4) {
      const q = Math.round((data[i] + data[i + 1] * 3 + data[i + 2] * 7 + data[i + 3] * 13) * 10000);
      h ^= q & 0xffffffff;
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }

  public update(
    renderer: THREE.WebGLRenderer,
    frame: CoastFrame,
    timer?: CoastGpuTimer
  ): CoastOutputs {
    // Section 3.2 Strict Freeze-Frame Invariance:
    // Except on explicit initialization/reset, dt <= 0 MUST NOT swap surface history, re-run impact, or mutate textures!
    if (
      !this.needsReset &&
      (frame.dt <= 0 || frame.simulationStepId === this.lastSimStepId)
    ) {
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

    // Sub-step only for large dt > 1/30s (max 3 substeps); small high-Hz dt (60/120Hz) uses exact dt!
    const rawDt = timeJump ? 0 : Math.max(0, frame.dt);
    const subSteps =
      rawDt > 1 / 30 + this.mobileStepTolerance ? Math.min(3, Math.ceil(rawDt / (1 / 30))) : 1;
    const stepDt = rawDt / subSteps;

    // 1. Pass 1: Local Surface Height & Incident Velocity (coastSurface)
    timer?.beginGpuPass('coastSurface');
    this.response.advance(renderer, this.flowImpactRT.texture, rawDt, timeJump, frame.state);
    this.surfaceMat.uniforms.uResponse.value = this.response.waves;
    const tmpSurf = this.surfacePrevRT;
    this.surfacePrevRT = this.surfaceCurrRT;
    this.surfaceCurrRT = tmpSurf;

    this.renderSurfacePass(renderer, frame, this.surfaceCurrRT);

    if (timeJump) {
      // Cold start / seek: sync prevSurface == currSurface -> zero startup flash!
      this.renderSurfacePass(renderer, frame, this.surfacePrevRT);
    }
    timer?.endGpuPass('coastSurface');

    // 2. Pass 1.5 & Pass 2: High-Hz Time-Constant Rise Filter + Impact, Deflected Flow & Leeward Vortex (coastFlow)
    timer?.beginGpuPass('coastFlow');
    const ru = this.riseMat.uniforms;
    ru.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    ru.uSurfacePrev.value = this.surfacePrevRT.texture;
    ru.uPrevRise.value = this.risePingRT.texture;
    ru.uDelta.value = Math.max(rawDt, 0.0001);
    ru.uColdStart.value = timeJump ? 1.0 : 0.0;
    const useSyntheticRiseOverride =
      this.syntheticPulse.enabled && this.syntheticPulse.rise > -900;
    ru.uPulseOverrideRise.value = useSyntheticRiseOverride ? 1.0 : 0.0;
    ru.uPulseRise.value = this.syntheticPulse.rise;

    this.quadMesh.material = this.riseMat;
    renderer.setRenderTarget(this.risePongRT);
    renderer.render(this.quadScene, this.quadCamera);
    const tmpR = this.risePingRT;
    this.risePingRT = this.risePongRT;
    this.risePongRT = tmpR;

    const fu = this.flowMat.uniforms;
    fu.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    fu.uRiseState.value = this.risePingRT.texture;
    fu.uColdStart.value = timeJump ? 1.0 : 0.0;
    fu.uEnableContact.value = frame.state.enableCoastContact ? 1.0 : 0.0;
    fu.uEnableFlow.value = frame.state.enableCoastFlow ? 1.0 : 0.0;
    fu.uPauseInjection.value = frame.state.pauseFoamInjection ? 1.0 : 0.0;
    fu.uImpactThreshold.value = frame.state.coastImpactThreshold;
    fu.uImpactBandwidth.value = frame.state.coastImpactBandwidth;
    fu.uWakeStrength.value = frame.state.coastWakeStrength;

    this.quadMesh.material = this.flowMat;
    renderer.setRenderTarget(this.flowImpactRT);
    renderer.render(this.quadScene, this.quadCamera);
    this.response.illuminate(renderer, this.surfaceCurrRT.texture, this.flowImpactRT.texture, frame.time, frame.state);
    timer?.endGpuPass('coastFlow');

    // 3. Pass 3, 4 & 5: Local Rock Foam + Wetness Memory + 64x2 Unified Event Summary (coastWetSpray)
    timer?.beginGpuPass('coastWetSpray');
    const foamU = this.foamMat.uniforms;
    foamU.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    foamU.uFlowImpact.value = this.flowImpactRT.texture;
    foamU.uTime.value = frame.time;
    foamU.uStepId.value = frame.simulationStepId;
    foamU.uPauseInjection.value = frame.state.pauseFoamInjection ? 1.0 : 0.0;
    foamU.uDisableDiffusion.value = this.disableDiffusionForTest ? 1.0 : 0.0;
    foamU.uFoamLifetime.value = frame.state.coastFoamLifetime;
    foamU.uFreshDuration.value = frame.state.freshFoamDuration;
    foamU.uMatureDuration.value = frame.state.matureFoamDuration;
    foamU.uInjectRate.value = 11.5;

    const wetU = this.wetMat.uniforms;
    wetU.uSurfaceCurr.value = this.surfaceCurrRT.texture;
    wetU.uFlowImpact.value = this.flowImpactRT.texture;
    wetU.uStepId.value = frame.simulationStepId;
    wetU.uWaveHeight.value = frame.state.waveHeight;
    wetU.uWetDryTime.value = frame.state.coastWetDryTime;
    wetU.uPauseInjection.value = frame.state.pauseFoamInjection ? 1.0 : 0.0;

    let prevFoamTexForSummary = this.rockFoamPingRT.texture;

    if (timeJump) {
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
      prevFoamTexForSummary = this.rockFoamPingRT.texture;
    } else if (rawDt > 0.00001) {
      for (let s = 0; s < subSteps; s++) {
        prevFoamTexForSummary = this.rockFoamPingRT.texture;
        foamU.uClear.value = 0.0;
        foamU.uDelta.value = stepDt;
        foamU.uStepId.value = frame.simulationStepId * 3 + s;
        foamU.uPrevRockFoam.value = this.rockFoamPingRT.texture;
        this.quadMesh.material = this.foamMat;
        renderer.setRenderTarget(this.rockFoamPongRT);
        renderer.render(this.quadScene, this.quadCamera);
        const tmpF = this.rockFoamPingRT;
        this.rockFoamPingRT = this.rockFoamPongRT;
        this.rockFoamPongRT = tmpF;

        wetU.uClear.value = 0.0;
        wetU.uDelta.value = stepDt;
        wetU.uStepId.value = frame.simulationStepId * 3 + s;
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

    // Pass 5: Summarize GPU contour segment impact/eta/rise/foamAdded/wetReach & poll/queue async PBO
    if (!timeJump) {
      this.runEventSummaryAndReadback(renderer, frame, prevFoamTexForSummary);
    }

    timer?.endGpuPass('coastWetSpray');

    this.needsReset = false;
    this.lastTime = frame.time;
    this.lastSimStepId = frame.simulationStepId;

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
    su.uWaveHeight.value = frame.state.waveHeight;
    su.uWavesA.value = w.wavesA;
    su.uWavesB.value = w.wavesB;
    su.uWaveCount.value = w.waveCount;
    su.uUseFft.value = w.fftEnabled ? 1.0 : 0.0;
    su.uFftDisp0.value = w.fftDisp0;
    su.uFftSlope0.value = w.fftSlope0;
    su.uFftDisp1.value = w.fftDisp1;
    su.uFftSlope1.value = w.fftSlope1;
    su.uFftPrevDisp0.value = w.fftPrevDisp0;
    su.uFftPrevDisp1.value = w.fftPrevDisp1;
    su.uFftVelDt.value = w.fftPrevDt;
    su.uUseFftVelocity.value = frame.state.useFftVelocity ? 1.0 : 0.0;
    su.uFftStrength.value = w.fftStrength;
    su.uWaveGroupStrength.value = w.waveGroupStrength;
    su.uWaveGroupScale.value = w.waveGroupScale;
    su.uCrestSharpness.value = w.crestSharpness;
    su.uWaveAsymmetry.value = w.waveAsymmetry;

    renderer.render(this.surfaceScene, this.surfaceCamera);
  }

  public dispose(): void {
    this.response.dispose();
    this.disposePbos();
    this.segmentLookupTex.dispose();
    this.surfaceCurrRT.dispose();
    this.surfacePrevRT.dispose();
    this.risePingRT.dispose();
    this.risePongRT.dispose();
    this.flowImpactRT.dispose();
    this.rockFoamPingRT.dispose();
    this.rockFoamPongRT.dispose();
    this.wetPingRT.dispose();
    this.wetPongRT.dispose();
    this.eventSummaryRT.dispose();
    this.surfaceMesh.geometry.dispose();
    this.surfaceMat.dispose();
    this.quadMesh.geometry.dispose();
    this.syntheticSurfMat.dispose();
    this.riseMat.dispose();
    this.flowMat.dispose();
    this.foamMat.dispose();
    this.wetMat.dispose();
    this.eventSummaryMat.dispose();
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
