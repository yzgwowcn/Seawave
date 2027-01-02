import * as THREE from 'three';
import breakersGlsl from '../shaders/breakers.glsl';
import noiseGlsl from '../shaders/noise.glsl';
import { EnvironmentState } from '../environment/EnvironmentState';
import { MAX_GERSTNER_WAVES, WaveSpectrum } from './WaveSpectrum';
import { COASTAL_ROCKS, GLOBAL_FOAM_FIELD } from './CoastLayout';

/**
 * World-space bounds covered by the Persistent Ping-Pong Foam RenderTarget.
 * X: [-80m, +80m] (160m wide)
 * Z: [-144m, +16m] (160m deep, covering beach at z ~ +6.6m out to z = -144m mid-ocean)
 */
export const FOAM_FIELD_ORIGIN = new THREE.Vector2(
  GLOBAL_FOAM_FIELD.originX,
  GLOBAL_FOAM_FIELD.originZ
);
export const FOAM_FIELD_SIZE = GLOBAL_FOAM_FIELD.size;

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * GPU Bake Shader 1: Seamless Periodic 512x512 Micro/Meso Foam Bubble & Cellular Web Texture
 * Every noise function wraps cleanly on integer period N so UV RepeatWrapping has ZERO seam!
 * Channels:
 * - R: Multi-scale Micro-Bubbles (varied bubble domes + razor-thin bright soap-film walls)
 * - G: Meso-scale Torn Foam Web & Stretched Filaments (3-30cm interconnected lacy strands)
 * - B: Multi-sized Seawater Pore Cutouts (large ruptured bubble holes + tiny pinholes)
 * - A: Micro-Bubble 3D Height Relief (for computing independent Foam Normal)
 */
const BAKE_FOAM_DETAIL_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  vec2 hash2p(vec2 p, float period) {
    vec2 w = mod(p, period);
    vec3 p3 = fract(vec3(w.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  float hash1p(vec2 p, float period) {
    vec2 w = mod(p, period);
    vec3 p3 = fract(vec3(w.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float pValueNoise(vec2 uv, float period) {
    vec2 p = uv * period;
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float a = hash1p(i, period);
    float b = hash1p(i + vec2(1.0, 0.0), period);
    float c = hash1p(i + vec2(0.0, 1.0), period);
    float d = hash1p(i + vec2(1.0, 1.0), period);
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  // Periodic Voronoi returning vec4(F1, F2 - F1, cellId, cellSizeBias)
  vec4 pVoronoi(vec2 uv, float period) {
    vec2 p = uv * period;
    vec2 n = floor(p);
    vec2 f = fract(p);
    float f1 = 8.0;
    float f2 = 8.0;
    float cid = 0.0;
    float csize = 0.5;

    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 nb = vec2(float(x), float(y));
        vec2 rnd = hash2p(n + nb, period);
        vec2 pt = nb + 0.12 + 0.76 * rnd;
        vec2 diff = pt - f;
        // Weighted metric creates naturally unequal bubble sizes (never uniform hexagons!)
        float weight = 0.78 + 0.44 * hash1p(n + nb + 19.0, period);
        float d = length(diff) * weight;
        if (d < f1) {
          f2 = f1;
          f1 = d;
          cid = rnd.x;
          csize = weight;
        } else if (d < f2) {
          f2 = d;
        }
      }
    }
    return vec4(f1, max(0.0, f2 - f1), cid, csize);
  }

  void main() {
    // Nonlinear periodic domain warp breaks all geometric regularity
    vec2 warp1 = vec2(
      pValueNoise(vUv + vec2(0.13, 0.47), 6.0) - 0.5,
      pValueNoise(vUv + vec2(0.71, 0.29), 6.0) - 0.5
    ) * 0.085;
    vec2 warp2 = vec2(
      pValueNoise(vUv * 1.0 + warp1 + vec2(0.31, 0.83), 16.0) - 0.5,
      pValueNoise(vUv * 1.0 + warp1 + vec2(0.59, 0.17), 16.0) - 0.5
    ) * 0.032;

    vec2 wUv = vUv + warp1 + warp2;

    // Multi-scale Voronoi cellular bubble layers (coarse holes, medium clusters, fine micro-bubbles, pinpoint froth)
    vec4 vCoarse = pVoronoi(wUv, 10.0);
    vec4 vMed    = pVoronoi(vUv + warp1 * 0.65 + warp2, 24.0);
    vec4 vFine   = pVoronoi(vUv + warp2 * 0.8, 56.0);
    vec4 vMicro  = pVoronoi(vUv + warp2 * 0.4, 112.0);

    // 1. Meso Web & Lacy Filaments (Channel G):
    // Thin interconnected foam walls between ruptured cells (F2 - F1 small -> high web density)
    float webCoarse = 1.0 - smoothstep(0.02, 0.24, vCoarse.y);
    float webMed    = 1.0 - smoothstep(0.015, 0.22, vMed.y);
    float ridged = 1.0 - abs(pValueNoise(wUv, 12.0) * 2.0 - 1.0);
    float ridged2 = 1.0 - abs(pValueNoise(wUv + vec2(0.27, 0.61), 28.0) * 2.0 - 1.0);
    float mesoWeb = clamp(
      webCoarse * 0.46 +
      webMed * 0.42 +
      pow(ridged, 2.2) * 0.28 +
      pow(ridged2, 2.0) * 0.18,
      0.0,
      1.0
    );

    // 2. Micro-Bubbles (Channel R):
    // Tiny bubble rims + dense fine froth granules + subtle larger bubble highlights
    float rimMed   = 1.0 - smoothstep(0.01, 0.13, vMed.y);
    float rimFine  = 1.0 - smoothstep(0.01, 0.16, vFine.y);
    float rimMicro = 1.0 - smoothstep(0.02, 0.24, vMicro.y);
    float domeFine = smoothstep(0.55, 0.08, vFine.x) * (0.45 + 0.55 * vFine.z);
    float granule  = pValueNoise(vUv, 96.0);

    float microBubbles = clamp(
      rimFine * 0.40 +
      rimMicro * 0.32 +
      rimMed * 0.22 +
      domeFine * 0.28 +
      granule * 0.18,
      0.0,
      1.0
    );

    // 3. Seawater Pore Cutouts / Ruptured Holes (Channel B):
    // Selective cells rupture into clear dark seawater holes of varied diameters!
    float holeCoarse = smoothstep(0.46, 0.10, vCoarse.x) * step(0.38, vCoarse.z);
    float holeMed    = smoothstep(0.44, 0.08, vMed.x) * step(0.34, vMed.z);
    float holeFine   = smoothstep(0.40, 0.06, vFine.x) * step(0.46, vFine.z);
    float poreHoles  = clamp(max(holeCoarse * 0.95, max(holeMed * 0.85, holeFine * 0.68)), 0.0, 1.0);

    // 4. 3D Bubble Relief Heightfield (Channel A):
    // Rounded bubble domes + raised lacy ridges for crisp normal mapping
    float domeCoarse = clamp(1.0 - vCoarse.x * 1.45, 0.0, 1.0) * (1.0 - holeCoarse * 0.8);
    float domeMed    = clamp(1.0 - vMed.x * 1.55, 0.0, 1.0) * (1.0 - holeMed * 0.7);
    float domeF      = clamp(1.0 - vFine.x * 1.65, 0.0, 1.0);
    float heightField = clamp(
      mesoWeb * 0.38 +
      domeCoarse * 0.18 +
      domeMed * 0.24 +
      domeF * 0.26 +
      rimFine * 0.14 -
      poreHoles * 0.35,
      0.0,
      1.0
    );

    gl_FragColor = vec4(microBubbles, mesoWeb, poreHoles, heightField);
  }
`;

/**
 * GPU Bake Shader 2 (V4.1): Grid-Free Seamless Periodic 512x512 Spectral Wind-Ripple & Capillary Slope Map
 * Eliminates symmetric +-45 deg plane waves that caused woven-fabric cross-hatching!
 * Uses prime-period domain-warped periodic gradient noise derivatives + localized single-cone
 * wavelet packets (NEVER infinite orthogonal plane waves!).
 * - RG: Level 4 Micro Wind Ripples (2-10cm organic wind-cone ripples)
 * - BA: Level 5 Capillary Waves (2-20mm isotropic-to-wind-biased micro-chop)
 */
const BAKE_RIPPLE_DETAIL_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  const float TWO_PI = 6.28318530718;

  vec2 hash2p(vec2 p, float period) {
    vec2 w = mod(p, period);
    vec3 p3 = fract(vec3(w.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    vec2 h = fract((p3.xx + p3.yz) * p3.zy);
    float ang = h.x * TWO_PI;
    return vec2(cos(ang), sin(ang));
  }

  // Periodic 2D gradient noise returning vec3(value, d/du, d/dv) strictly tile-seamless on [0,1]^2
  vec3 pGradDeriv(vec2 uv, float period) {
    vec2 p = uv * period;
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

    vec2 ga = hash2p(i + vec2(0.0, 0.0), period);
    vec2 gb = hash2p(i + vec2(1.0, 0.0), period);
    vec2 gc = hash2p(i + vec2(0.0, 1.0), period);
    vec2 gd = hash2p(i + vec2(1.0, 1.0), period);

    float va = dot(ga, f - vec2(0.0, 0.0));
    float vb = dot(gb, f - vec2(1.0, 0.0));
    float vc = dot(gc, f - vec2(0.0, 1.0));
    float vd = dot(gd, f - vec2(1.0, 1.0));

    float k0 = va;
    float k1 = vb - va;
    float k2 = vc - va;
    float k3 = va - vb - vc + vd;

    float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
    vec2 grad =
      ga + (gb - ga) * u.x + (gc - ga) * u.y + (ga - gb - gc + gd) * (u.x * u.y) +
      du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);

    return vec3(val, grad * period);
  }

  // Evaluates natural organic water-surface height slopes with ZERO orthogonal grid lines:
  // Combines 5 prime-period domain-warped gradient-noise octaves with subtle single-cone
  // spatially-windowed wavelets aligned along +Y (wind direction in texture space).
  vec2 evalOrganicSpectralSlopes(vec2 uv, float seed, bool isCapillary) {
    // Low-frequency periodic domain warp breaks any remaining square lattice axis alignment!
    vec3 w1 = pGradDeriv(uv + vec2(seed * 0.13, seed * 0.29), 3.0);
    vec3 w2 = pGradDeriv(uv + vec2(seed * 0.41, seed * 0.17), 5.0);
    vec2 warp = vec2(w1.x * 0.055 + w2.x * 0.025, w2.x * 0.055 - w1.x * 0.025);
    vec2 wUv = uv + warp;

    // 5 prime / non-power-of-two periodic octaves -> zero integer harmonic locking!
    float periods[5];
    float weights[5];
    if (!isCapillary) {
      // Micro Wind Ripples (Level 4: 8-30cm): crisp wind-aligned wavelets (crests perpendicular to +Y wind)
      periods[0] = 7.0;  weights[0] = 0.24;
      periods[1] = 13.0; weights[1] = 0.30;
      periods[2] = 23.0; weights[2] = 0.26;
      periods[3] = 41.0; weights[3] = 0.20;
      periods[4] = 71.0; weights[4] = 0.14;
    } else {
      // Fine Breeze & Capillary Micro-Ripples (Level 5: 2-8cm): high-frequency crisp directional facets
      periods[0] = 13.0;  weights[0] = 0.22;
      periods[1] = 23.0;  weights[1] = 0.28;
      periods[2] = 43.0;  weights[2] = 0.26;
      periods[3] = 79.0;  weights[3] = 0.22;
      periods[4] = 131.0; weights[4] = 0.16;
    }

    // Subtle periodic domain warp breaks square lattice alignment WITHOUT smearing ripples into cloudy blobs!
    vec2 gentleWarp = warp * 0.42;
    vec2 gUv = uv + gentleWarp;

    vec2 slope = vec2(0.0);
    for (int i = 0; i < 5; i++) {
      float p = periods[i];
      vec2 oUv = gUv + vec2(float(i) * 0.193 + seed * 0.07, float(i) * 0.317 - seed * 0.11);
      vec3 g = pGradDeriv(oUv, p);
      // Crisp trochoidal/capillary crest sharpening (asymmetric steeper front slopes)
      float crestBoost = 1.0 + 0.38 * g.x;
      vec2 sOct = g.yz * (weights[i] * crestBoost / max(p, 1.0));
      if (!isCapillary) {
        sOct.y *= 1.52;
        sOct.x *= 0.72;
      } else {
        sOct.y *= 1.24;
        sOct.x *= 0.88;
      }
      slope += sOct;
    }

    // Add localized single-cone wind-wavelet packets (all within +-24 deg of +Y, NEVER orthogonal +-45!)
    // Windowed by smooth periodic wave-group pockets so NO continuous grid lines ever cross the tile!
    vec2 coneWavelets[4];
    coneWavelets[0] = isCapillary ? vec2(3.0, 23.0)  : vec2(2.0, 13.0);
    coneWavelets[1] = isCapillary ? vec2(-4.0, 31.0) : vec2(-3.0, 19.0);
    coneWavelets[2] = isCapillary ? vec2(5.0, 47.0)  : vec2(4.0, 29.0);
    coneWavelets[3] = isCapillary ? vec2(-6.0, 67.0) : vec2(-4.0, 41.0);

    for (int j = 0; j < 4; j++) {
      vec2 kv = coneWavelets[j];
      float kLen = length(kv);
      float pkt = smoothstep(-0.18, 0.48, pGradDeriv(uv + vec2(float(j) * 0.29 + seed, float(j) * 0.43), 4.0 + float(j) * 2.0).x);
      float ph = TWO_PI * dot(kv, uv) + w1.x * 1.9 + w2.x * 0.9 + float(j) * 2.13 + seed * 3.7;
      float dW = (cos(ph) + 0.34 * cos(2.0 * ph)) * pkt;
      slope += (kv / kLen) * (dW * (isCapillary ? 0.11 : 0.14) / sqrt(float(j + 1)));
    }

    // High-contrast slope encoding into [0, 1] preserving crisp close-range micro-facets
    return clamp(slope * 0.86 + 0.5, 0.0, 1.0);
  }

  void main() {
    vec2 slopeL4 = evalOrganicSpectralSlopes(vUv, 1.37, false);
    vec2 slopeL5 = evalOrganicSpectralSlopes(vUv, 5.83, true);
    gl_FragColor = vec4(slopeL4, slopeL5);
  }
`;

/**
 * GPU Ping-Pong Persistent World-Space Foam & Subsurface Bubble Simulation Shader (V4.1):
 * Tracks independent physical lifecycles decoupled from wave phase speed:
 * - R: Surface Foam Density [0..1.6] (advected by surface drift + orbital + shore swash)
 * - G: Continuous Foam Freshness [0..1.0] (Stage 1 Fresh -> Stage 2 Mature -> Stage 3 Decaying)
 * - B: Submerged Entrained Bubble Cloud Concentration [0..1.6] (wider lateral diffusion, slower subsurface drift!)
 * - A: Local Effective Foam Thickness / Breaking Energy [0..1.5] + coastal rock wash wetness
 */
const FOAM_SIM_FRAG = /* glsl */ `
  precision highp float;

  #define MAX_WAVES ${MAX_GERSTNER_WAVES}

  ${breakersGlsl}
  uniform sampler2D uPrevFoam;
  uniform vec2 uFieldOrigin;
  uniform float uFieldSize;
  uniform float uTexelSize;

  uniform float uTime;
  uniform float uDelta;
  uniform float uClear;

  uniform float uWindSpeed;
  uniform vec2 uWindDir;
  uniform float uWaveHeight;
  uniform float uFoamCoverage;
  uniform float uFoamLifetime;
  uniform float uFoamDecay;
  uniform float uFoamAdvection;
  uniform float uFoamFragmentation;
  uniform float uFreshFoamDuration;
  uniform float uMatureFoamDuration;
  uniform float uBubbleLifetime;
  uniform float uBubbleDiffusion;
  uniform float uWhitecapThreshold;
  uniform float uWhitecapIntensity;
  uniform float uShoreFoamWidth;
  uniform float uShoreFoamIntensity;

  uniform vec4 uWavesA[MAX_WAVES];
  uniform vec4 uWavesB[MAX_WAVES];
  uniform int uWaveCount;
  uniform float uWaveGroupStrength;
  uniform float uWaveGroupScale;
  uniform float uCrestSharpness;
  uniform float uWaveAsymmetry;
  uniform float uUseFft;
  uniform float uFftStrength;
  uniform float uUseLocalCoastFoam;
  uniform float uPauseFoamInjection;
  uniform sampler2D uFftDisp0;
  uniform sampler2D uFftDisp1;
  uniform vec4 uRocks[4];

  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float vNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
      mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
    for (int i = 0; i < 3; i++) {
      v += a * vNoise(p);
      p = rot * p * 2.07 + vec2(13.1, 29.7);
      a *= 0.5;
    }
    return v;
  }

  float getCoastlineZ(float x) {
    return 6.65
      + sin(x * 0.14 + 0.4) * 0.36
      + cos(x * 0.31 - 0.8) * 0.18
      + sin(x * 0.065) * 0.55;
  }

  float getSeabedHeight(vec2 xz) {
    float shoreZ = getCoastlineZ(xz.x);
    float distSea = shoreZ - xz.y;
    float h = -distSea * 0.21 - pow(max(distSea, 0.0), 1.52) * 0.115;
    h += sin(distSea * 0.65 + sin(xz.x * 0.22) * 1.4) * 0.06 *
      smoothstep(0.0, 2.5, distSea) * (1.0 - smoothstep(5.0, 14.0, distSea));
    for (int i = 0; i < 4; i++) {
      float rRad = uRocks[i].z;
      if (rRad > 0.01) {
        float d = length(xz - uRocks[i].xy);
        h += exp(-pow(d / (rRad * 1.45), 2.0)) * (uRocks[i].w * 0.55);
      }
    }
    return h;
  }

  float evaluateWaveGroupEnv(vec2 xz, float time, vec2 dirA, vec2 dirB) {
    if (uWaveGroupStrength < 0.01) return 1.0;
    float gs = max(0.35, uWaveGroupScale);
    float g1 = 0.5 + 0.5 * sin(dot(xz, dirA) * (0.092 * gs) - time * 0.34 + sin(dot(xz, vec2(-dirA.y, dirA.x)) * 0.038) * 1.8);
    float g2 = 0.5 + 0.5 * sin(dot(xz, dirB) * (0.152 * gs) - time * 0.48 + 2.17);
    float pkt = smoothstep(0.08, 0.92, g1 * 0.62 + g2 * 0.38);
    return mix(1.0, mix(0.48, 1.46, pkt), clamp(uWaveGroupStrength, 0.0, 1.0));
  }

  void main() {
    if (uClear > 0.5) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec2 worldXZ = uFieldOrigin + vUv * uFieldSize;
    float seabedY = getSeabedHeight(worldXZ);
    float restDepth = max(0.0, -seabedY);
    float shoreDist = getCoastlineZ(worldXZ.x) - worldXZ.y;

    // 1. Evaluate live wave kinematics synchronized 1:1 with waves.glsl (using shared uFftStrength)!
    float shoreDamp = smoothstep(0.0, 1.45, restDepth);
    float shoalingBoost = 1.0 + 0.30 * smoothstep(0.25, 1.35, restDepth) * (1.0 - smoothstep(1.8, 7.5, restDepth));
    float waveGroup = evaluateWaveGroupEnv(worldXZ, uTime, uWavesA[0].xy, uWavesA[2].xy);
    float gerstnerGain = mix(1.0, 0.78, uUseFft * uFftStrength);
    float horizGerstnerGain = mix(0.92, 0.68, uUseFft * uFftStrength);
    float sharpK = clamp(uCrestSharpness, 0.0, 1.15);
    float asymK = clamp(uWaveAsymmetry, 0.0, 1.15);

    float dispY = 0.0;
    vec2 orbitalVel = vec2(0.0);
    float jxx = 1.0;
    float jzz = 1.0;
    float jxz = 0.0;
    float curvature = 0.0;

    // Dominant wave propagation direction (shoreward + wind-biased)
    vec2 domWaveDir = normalize(mix(vec2(0.0, 1.0), uWindDir, 0.55));

    for (int i = 0; i < MAX_WAVES; i++) {
      if (i >= uWaveCount) break;
      vec4 wA = uWavesA[i];
      vec4 wB = uWavesB[i];
      float amp = wA.w;
      if (amp < 0.001) continue;

      vec2 dir = wA.xy;
      float isSwell = wB.w;
      float scaleWeight = mix(gerstnerGain, 1.0, isSwell);
      float horizWeight = mix(horizGerstnerGain, 0.90, isSwell);
      float grpMod = mix(0.65 + 0.35 * waveGroup, waveGroup, isSwell * 0.8 + 0.2);

      float k = 6.28318530718 / max(wA.z, 0.25);
      float effAmp = amp * scaleWeight * shoreDamp * grpMod;
      float effSteep = clamp(wB.x * horizWeight * shoalingBoost * (0.82 + 0.18 * grpMod), 0.0, 0.42);
      float phase = dot(dir, worldXZ) * k - wB.y * uTime + wB.z;
      float c = cos(phase);
      float s = sin(phase);
      float s2 = sin(2.0 * phase - 0.65);

      float stokesCoeff = 0.20 * sharpK * min(effSteep * 1.35, 0.48);
      float asymCoeff = 0.12 * asymK * min(effSteep * 1.35, 0.48);
      dispY += effAmp * (s + stokesCoeff * (c * c - 0.5) + asymCoeff * s2);
      orbitalVel += dir * (wB.y * effAmp * s * 0.45);

      jxx += -dir.x * dir.x * effSteep * s;
      jzz += -dir.y * dir.y * effSteep * s;
      jxz += -dir.x * dir.y * effSteep * s;

      // Positive curvature at sharp wave peaks (-Laplacian of height)
      float negD2Y = s + 2.0 * stokesCoeff * (c * c - s * s) + 4.0 * asymCoeff * s2;
      curvature += (k * effAmp) * negD2Y * min(k, 1.85) * 0.44;
    }

    if (uUseFft > 0.5) {
      float f0 = shoreDamp * uFftStrength * (0.75 + 0.25 * waveGroup);
      float f1 = shoreDamp * uFftStrength * (0.70 + 0.30 * waveGroup);
      vec4 d0 = texture2D(uFftDisp0, worldXZ / 173.0);
      vec2 rotXZ = mat2(0.848, -0.530, 0.530, 0.848) * worldXZ;
      vec4 d1 = texture2D(uFftDisp1, rotXZ / 29.7);
      dispY += d0.y * f0 + d1.y * f1;
      float fftFold = max(0.0, d0.a * f0 * 0.52 + d1.a * f1 * 0.62);
      jxx -= fftFold * 0.36;
      jzz -= fftFold * 0.36;
      curvature += fftFold * 0.88;
    }

    // Unclamped breaking energy compression drives open-ocean whitecap initiation (Section 04.1)
    float unclampedJacobian = jxx * jzz - jxz * jxz;
    float compression = max(0.0, 1.0 - unclampedJacobian);

    // 2. Local Surface Water Flow Velocity (Wind Drift + Orbital + Shore Swash)
    vec2 flowVel = uWindDir * (0.22 + uWindSpeed * 0.055) + orbitalVel * 0.35;

    vec2 pulse = restDepth < 3.2 ? swashPulse(worldXZ,shoreDist,uTime,uWaveHeight) : vec2(0.);
    float swashSurge = pulse.y;
    if (restDepth < 2.8) {
      float swashMask = 1.0 - smoothstep(0.0, 2.8, restDepth);
      flowVel.y += swashSurge * 0.85 * swashMask;
      flowVel.x += cos(worldXZ.x * 0.25 + uTime * 0.4) * 0.22 * swashMask;
    }

    // Legacy rock collision/wake sources are disabled when V4.2 local CoastalInteraction is enabled (Section 8.3)!
    float rockCollisionGen = 0.0;
    float rockWakeGen = 0.0;
    float rockSplashWash = 0.0;

    if (uUseLocalCoastFoam < 0.5) {
      for (int i = 0; i < 4; i++) {
        float rRad = uRocks[i].z;
        if (rRad <= 0.01) continue;
        vec2 rel = worldXZ - uRocks[i].xy;
        float ang = atan(rel.y, rel.x);
        float contourJitter = 0.88 + 0.16 * sin(ang * 3.0 + float(i) * 2.1) + 0.10 * cos(ang * 5.0 - float(i) * 1.7);
        float effRad = rRad * contourJitter;
        float dist = length(rel);
        vec2 rOut = rel / max(dist, 0.001);

        float alongFlow = dot(rOut, domWaveDir);
        float sideFlow = abs(dot(rOut, vec2(-domWaveDir.y, domWaveDir.x)));

        if (dist < effRad * 2.8) {
          vec2 tangent = vec2(-domWaveDir.y, domWaveDir.x) * sign(dot(rel, vec2(-domWaveDir.y, domWaveDir.x)));
          float deflect = 1.0 - smoothstep(effRad * 0.85, effRad * 2.8, dist);
          flowVel = mix(flowVel, normalize(domWaveDir * 0.65 + tangent * 0.85) * (0.9 + uWindSpeed * 0.08), deflect * 0.78);
        }

        float windwardMask = 1.0 - smoothstep(-0.52, 0.32, alongFlow);
        float impactBand = (1.0 - smoothstep(effRad * 0.96, effRad * 1.72, dist)) * smoothstep(effRad * 0.58, effRad * 0.94, dist);
        float waveArrival = smoothstep(-0.12, 0.30, dispY / max(0.3, uWaveHeight) + sin(uTime * 1.35 - float(i) * 1.9) * 0.32);
        float patchBreak = fbm(worldXZ * 1.55 - domWaveDir * uTime * 0.55);
        rockCollisionGen += windwardMask * impactBand * (0.58 + 0.85 * waveArrival) * smoothstep(0.18, 0.66, patchBreak) * 1.45;

        float leeMask = smoothstep(-0.22, 0.78, alongFlow);
        float splitArm = smoothstep(0.12, 0.48, sideFlow) * (1.0 - smoothstep(0.58, 1.02, sideFlow));
        float wakeDist = (1.0 - smoothstep(effRad * 0.92, effRad * 3.4, dist)) * smoothstep(effRad * 0.62, effRad * 0.94, dist);
        float wakeTurb = fbm(worldXZ * 1.85 - flowVel * uTime * 0.35 + float(i) * 7.3);
        rockWakeGen += leeMask * splitArm * wakeDist * smoothstep(0.24, 0.72, wakeTurb) * (0.55 + 0.55 * waveArrival) * 1.35;

        float washReach = (1.0 - smoothstep(effRad * 0.35, effRad * 1.5, dist)) * (0.48 + 0.52 * max(0.0, dispY * 1.5 + 0.25));
        rockSplashWash = max(rockSplashWash, washReach);
      }
    }

    // 3. Dual-Velocity Semi-Lagrangian Advection
    float dt = clamp(uDelta, 0.001, 0.30);
    vec2 backXZ = worldXZ - flowVel * (dt * uFoamAdvection);
    vec2 backUv = (backXZ - uFieldOrigin) / uFieldSize;
    float inBounds = step(0.002, backUv.x) * step(backUv.x, 0.998) * step(0.002, backUv.y) * step(backUv.y, 0.998);
    vec4 prevSurf = texture2D(uPrevFoam, clamp(backUv, 0.001, 0.999)) * inBounds;

    float spreadStep = uTexelSize * (1.05 + 0.75 * prevSurf.a);
    vec4 nL = texture2D(uPrevFoam, clamp(backUv - vec2(spreadStep, 0.0), 0.001, 0.999)) * inBounds;
    vec4 nR = texture2D(uPrevFoam, clamp(backUv + vec2(spreadStep, 0.0), 0.001, 0.999)) * inBounds;
    vec4 nD = texture2D(uPrevFoam, clamp(backUv - vec2(0.0, spreadStep), 0.001, 0.999)) * inBounds;
    vec4 nU = texture2D(uPrevFoam, clamp(backUv + vec2(0.0, spreadStep), 0.001, 0.999)) * inBounds;
    vec4 neighborAvg = 0.25 * (nL + nR + nD + nU);
    vec4 neighborMax = max(max(nL, nR), max(nD, nU));
    vec4 expandedSurf = mix(prevSurf, max(neighborAvg, neighborMax * 0.86), clamp(dt * 1.65, 0.0, 0.32));

    vec2 bubBackXZ = worldXZ - flowVel * (dt * uFoamAdvection * 0.64);
    vec2 bubUv = (bubBackXZ - uFieldOrigin) / uFieldSize;
    float bubInBounds = step(0.002, bubUv.x) * step(bubUv.x, 0.998) * step(0.002, bubUv.y) * step(bubUv.y, 0.998);
    float bubStep = uTexelSize * (1.15 + 1.10 * clamp(uBubbleDiffusion, 0.2, 2.5));
    float bC = texture2D(uPrevFoam, clamp(bubUv, 0.001, 0.999)).b * bubInBounds;
    float bAvg = 0.25 * (
      texture2D(uPrevFoam, clamp(bubUv + vec2(bubStep, 0.0), 0.001, 0.999)).b +
      texture2D(uPrevFoam, clamp(bubUv - vec2(bubStep, 0.0), 0.001, 0.999)).b +
      texture2D(uPrevFoam, clamp(bubUv + vec2(0.0, bubStep), 0.001, 0.999)).b +
      texture2D(uPrevFoam, clamp(bubUv - vec2(0.0, bubStep), 0.001, 0.999)).b
    ) * bubInBounds;
    float diffusedBub = mix(bC, bAvg, clamp(dt * 1.55 * clamp(uBubbleDiffusion, 0.2, 2.5), 0.0, 0.42));

    // 4. Spatially Non-Uniform Dissipation, Continuous Aging & Subsurface Bubble Decay
    float decayNoise = fbm(worldXZ * 1.15 - flowVel * uTime * 0.22);
    float fragFactor = 1.0 + uFoamFragmentation * (1.08 - decayNoise * 1.45) * (1.0 - expandedSurf.r * 0.35);
    float rateScale = uFoamDecay / max(0.25, uFoamLifetime);

    float decayDensity = exp(-dt * (1.05 * rateScale) * max(0.45, fragFactor));
    float totalStageSpan = max(0.8, uFreshFoamDuration + uMatureFoamDuration);
    float ageDrop = dt / totalStageSpan;
    float decayBubble = exp(-dt * (1.45 / max(0.40, uBubbleLifetime)) * (0.78 + 0.44 * decayNoise));
    float decayThick = exp(-dt * (1.35 * rateScale) * max(0.55, fragFactor));

    // Retain a thin downwind film, without resetting age or adding volume
    // at the generating crest. Reuse upstream taps from the advection stencil.
    float wake = smoothstep(9.,19.,uWindSpeed)*smoothstep(2.,5.,restDepth);
    vec4 upwind = mix(uWindDir.x>0.?nL:nR,uWindDir.y>0.?nD:nU,abs(uWindDir.y));
    float tail = wake * smoothstep(.12,.65,upwind.r);
    float nextDensity = max(expandedSurf.r,mix(expandedSurf.r,upwind.r*.92,
                             min(1.,dt*3.2*tail))) * mix(decayDensity,pow(decayDensity,.69),tail);
    float nextFresh = max(0.0, expandedSurf.g - ageDrop);
    float nextBubbles = diffusedBub * decayBubble;
    float nextThick = expandedSurf.a * decayThick;

    // 5. Newly Generated Foam & Entrained Bubble Sources (Strictly gated off when uPauseFoamInjection > 0.5!)
    float totalNewSurf = 0.0;
    float newBubbles = 0.0;
    float newThickness = 0.0;
    float swashWash = 0.0;

    if (uPauseFoamInjection < 0.5) {
      float patchRand = fbm(worldXZ * 0.18 - uWindDir * uTime * 0.14);
      float windDrive = clamp((uWindSpeed - 3.5) / 16.0, 0.0, 1.35);
      float crestNorm = dispY / max(0.26, uWaveHeight * 0.68);

      float wcSpawn = spillingCrest(crestNorm,compression,curvature,patchRand,
        uWhitecapThreshold,uWhitecapIntensity,uFoamCoverage)*smoothstep(1.1,3.,restDepth);

      float shoreSpawn = 0.;
      float depth = dispY + pulse.x*(1.-smoothstep(0.,3.2,restDepth)) - seabedY;
      if (depth>0. && restDepth<2.8) {
        float tongues = fbm(vec2(worldXZ.x*.77,worldXZ.y*1.8-uTime*.31));
        shoreSpawn = swashFoam(depth,pulse.y,tongues,uShoreFoamWidth)*uShoreFoamIntensity;
      }

      float rockSurfSpawn = (rockCollisionGen * 1.38 + rockWakeGen * 1.08) *
        uShoreFoamIntensity * (0.98 + 0.45 * windDrive);

      totalNewSurf = clamp(max(wcSpawn, max(shoreSpawn, rockSurfSpawn)), 0.0, 1.6);
      newBubbles = clamp(
        wcSpawn * 1.25 +
        shoreSpawn * 0.56 +
        rockCollisionGen * uShoreFoamIntensity * 1.15 +
        rockWakeGen * uShoreFoamIntensity * 0.58,
        0.0,
        1.5
      );
      newThickness = clamp(
        wcSpawn * 1.32 +
        shoreSpawn * 1.05 +
        rockCollisionGen * uShoreFoamIntensity * 1.22 +
        rockWakeGen * uShoreFoamIntensity * 0.62,
        0.0,
        1.5
      );
      swashWash = shoreSpawn;
    }

    float finalDensity = clamp(max(nextDensity, totalNewSurf), 0.0, 1.6);
    float injectRatio = clamp(totalNewSurf / max(finalDensity, 0.08), 0.0, 1.0);
    float finalFresh = clamp(mix(nextFresh, 1.0, smoothstep(0.10, 0.72, injectRatio * totalNewSurf)), 0.0, 1.0);
    if (finalDensity < 0.008) finalFresh = 0.0;

    float finalBubbles = clamp(max(nextBubbles, newBubbles), 0.0, 1.5);
    float finalThick = clamp(max(max(nextThick, newThickness), max(rockSplashWash * 0.75, swashWash * 0.65)), 0.0, 1.5);

    gl_FragColor = vec4(finalDensity, finalFresh, finalBubbles, finalThick);
  }
`;

/**
 * Photorealism V2 Multi-Scale Persistent Foam & Micro-Detail Texture System:
 * 1. Bakes seamless mipmapped 512x512 `foamDetailTex` (micro-bubbles, meso torn web, pore holes, 3D bubble height).
 * 2. Bakes seamless mipmapped 512x512 `rippleDetailTex` (Level 3 short ripples & Level 4 capillary chop slopes).
 * 3. Simulates a 512x512 HalfFloat Ping-Pong World-Space Persistent Foam RenderTarget with
 *    generation, expansion, water-flow advection, fragmentation, dissipation, and rock wetness memory.
 */
export class FoamSystem {
  public effectiveCoverage = 0.34;
  public readonly fieldOrigin = FOAM_FIELD_ORIGIN.clone();
  public readonly fieldSize = FOAM_FIELD_SIZE;

  private simSize = 512;
  private readonly detailSize = 1024;
  private readonly rtType: THREE.TextureDataType;

  public get simulationResolution(): number {
    return this.simSize;
  }

  public get detailResolution(): number {
    return this.detailSize;
  }

  private pingRT: THREE.WebGLRenderTarget;
  private pongRT: THREE.WebGLRenderTarget;
  private foamDetailRT: THREE.WebGLRenderTarget;
  private rippleDetailRT: THREE.WebGLRenderTarget;

  private quadScene: THREE.Scene;
  private quadCamera: THREE.OrthographicCamera;
  private quadMesh: THREE.Mesh;

  private bakeFoamMat: THREE.ShaderMaterial;
  private bakeRippleMat: THREE.ShaderMaterial;
  private noiseTile?: THREE.WebGLRenderTarget;
  private bakeNoise?: THREE.ShaderMaterial;
  get noiseTileBytes() { return this.noiseTile ? this.noiseTile.width * this.noiseTile.height * 2 : 0; }

  // Mobile background only. Match the central 56 units of analytic noise and
  // blend opposite edges over four units to make a continuous 64-unit tile.
  createNoiseTile() {
    this.noiseTile = new THREE.WebGLRenderTarget(1024, 1024, {
      format: THREE.RGFormat, type: THREE.UnsignedByteType,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      depthBuffer: false, generateMipmaps: false,
    });
    this.bakeNoise = new THREE.ShaderMaterial({
      defines: { BAKE_SURFACE_NOISE: 1 }, uniforms: { uNoiseOctaves: {value:4} },
      vertexShader: QUAD_VERT, depthTest: false, depthWrite: false,
      fragmentShader: noiseGlsl + `
        vec2 pattern(vec2 p) { return vec2(fbm2D(p), ridgedFbm2D(p)); }
        void main() {
          vec2 p = (gl_FragCoord.xy-512.)/16.;
          vec2 edge = smoothstep(vec2(28.),vec2(32.),abs(p))*.5;
          vec2 q = p-sign(p)*64.;
          vec2 v = pattern(p);
          if (edge.x>0.) v = mix(v,pattern(vec2(q.x,p.y)),edge.x);
          if (edge.y>0.) {
            vec2 b = pattern(vec2(p.x,q.y));
            if (edge.x>0.) b = mix(b,pattern(q),edge.x);
            v = mix(v,b,edge.y);
          }
          gl_FragColor = vec4(v,0.,1.);
        }`
    });
    return this.noiseTile.texture;
  }

  invalidateDetails() { this.bakedDetails = false; }

  warmup(r:THREE.WebGLRenderer){
    const original=this.quadMesh.material;
    for(const mat of [this.simMat,this.bakeFoamMat,this.bakeRippleMat,this.bakeNoise]){
      if (!mat) continue;
      this.quadMesh.material=mat;
      r.compile(this.quadScene,this.quadCamera);
    }
    this.quadMesh.material=original;
  }
  private simMat: THREE.ShaderMaterial;

  private bakedDetails = false;
  private needsWarmup = true;
  private lastSimTime = -999;

  constructor(supportsFloatRT: boolean, simSize = 512) {
    this.simSize = simSize;
    this.rtType = supportsFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType;

    this.pingRT = this.createSimRT(this.simSize);
    this.pongRT = this.createSimRT(this.simSize);

    // Detail textures use UnsignedByte + full hardware trilinear mipmaps + RepeatWrapping + 8x Anisotropy
    const createDetailRT = () => {
      const rt = new THREE.WebGLRenderTarget(this.detailSize, this.detailSize, {
        type: THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: true,
      });
      rt.texture.anisotropy = 8;
      return rt;
    };

    this.foamDetailRT = createDetailRT();
    this.rippleDetailRT = createDetailRT();

    this.quadScene = new THREE.Scene();
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.bakeFoamMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: BAKE_FOAM_DETAIL_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.bakeRippleMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: BAKE_RIPPLE_DETAIL_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    const rockUniforms = COASTAL_ROCKS.map(
      (r) => new THREE.Vector4(r.x, r.z, r.radius, r.height)
    );
    while (rockUniforms.length < 4) {
      rockUniforms.push(new THREE.Vector4(0, 0, 0, 0));
    }

    const dummyWaves = Array.from(
      { length: MAX_GERSTNER_WAVES },
      () => new THREE.Vector4()
    );

    this.simMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: FOAM_SIM_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uPrevFoam: { value: null },
        uFieldOrigin: { value: this.fieldOrigin },
        uFieldSize: { value: this.fieldSize },
        uTexelSize: { value: 1.0 / this.simSize },
        uTime: { value: 0 },
        uDelta: { value: 0.016 },
        uClear: { value: 0 },
        uWindSpeed: { value: 5.2 },
        uWindDir: { value: new THREE.Vector2(0.46, 0.88) },
        uWaveHeight: { value: 0.82 },
        uFoamCoverage: { value: 0.34 },
        uFoamLifetime: { value: 1.0 },
        uFoamDecay: { value: 1.0 },
        uFoamAdvection: { value: 1.0 },
        uFoamFragmentation: { value: 0.72 },
        uFreshFoamDuration: { value: 0.8 },
        uMatureFoamDuration: { value: 2.6 },
        uBubbleLifetime: { value: 1.0 },
        uBubbleDiffusion: { value: 1.0 },
        uWhitecapThreshold: { value: 0.68 },
        uWhitecapIntensity: { value: 0.55 },
        uShoreFoamWidth: { value: 1.0 },
        uShoreFoamIntensity: { value: 0.88 },
        uWavesA: { value: dummyWaves },
        uWavesB: { value: dummyWaves },
        uWaveCount: { value: MAX_GERSTNER_WAVES },
        uWaveGroupStrength: { value: 0.58 },
        uWaveGroupScale: { value: 1.0 },
        uCrestSharpness: { value: 0.68 },
        uWaveAsymmetry: { value: 0.56 },
        uUseFft: { value: 0 },
        uFftStrength: { value: 0.85 },
        uUseLocalCoastFoam: { value: 1.0 },
        uPauseFoamInjection: { value: 0.0 },
        uFftDisp0: { value: null },
        uFftDisp1: { value: null },
        uRocks: { value: rockUniforms },
      },
    });

    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.simMat);
    this.quadScene.add(this.quadMesh);
  }

  public get historyTexture(): THREE.Texture {
    return this.pingRT.texture;
  }

  public get detailTexture(): THREE.Texture {
    return this.foamDetailRT.texture;
  }

  public get rippleTexture(): THREE.Texture {
    return this.rippleDetailRT.texture;
  }

  private createSimRT(size: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(size, size, {
      type: this.rtType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }

  public setSimulationResolution(newSize: number): void {
    const clamped = Math.max(256, Math.min(1024, newSize));
    if (clamped === this.simSize) return;
    this.simSize = clamped;
    this.pingRT.dispose();
    this.pongRT.dispose();
    this.pingRT = this.createSimRT(this.simSize);
    this.pongRT = this.createSimRT(this.simSize);
    this.simMat.uniforms.uTexelSize.value = 1.0 / this.simSize;
    this.needsWarmup = true;
  }

  private clearOnlyNext = false;

  public resetHistory(mode: 'warmup' | 'clear' = 'clear'): void {
    this.needsWarmup = true;
    this.clearOnlyNext = mode === 'clear';
  }

  public setUseLocalCoastFoam(enabled: boolean): void {
    this.simMat.uniforms.uUseLocalCoastFoam.value = enabled ? 1.0 : 0.0;
  }

  private ensureDetailTexturesBaked(renderer: THREE.WebGLRenderer): void {
    if (this.bakedDetails) return;
    this.bakedDetails = true;

    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.foamDetailRT.texture.anisotropy = maxAniso;
    this.rippleDetailRT.texture.anisotropy = maxAniso;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    this.quadMesh.material = this.bakeFoamMat;
    renderer.setRenderTarget(this.foamDetailRT);
    renderer.render(this.quadScene, this.quadCamera);

    this.quadMesh.material = this.bakeRippleMat;
    renderer.setRenderTarget(this.rippleDetailRT);
    renderer.render(this.quadScene, this.quadCamera);

    if (this.bakeNoise && this.noiseTile) {
      this.quadMesh.material = this.bakeNoise;
      renderer.setRenderTarget(this.noiseTile);
      renderer.render(this.quadScene, this.quadCamera);
    }
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  public update(
    renderer: THREE.WebGLRenderer,
    spectrum: WaveSpectrum,
    state: EnvironmentState,
    time: number,
    delta?: number,
    fftStrength = 0.85
  ): void {
    this.ensureDetailTexturesBaked(renderer);

    const windBoost = Math.max(0, (state.windSpeed - 8.0) * 0.016);
    this.effectiveCoverage = Math.min(
      1.6,
      Math.max(0, state.foamCoverage + windBoost)
    );

    const timeDiff = time - this.lastSimTime;
    const jumped =
      this.needsWarmup || Math.abs(timeDiff) > 1.8 || timeDiff < -0.001;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    const u = this.simMat.uniforms;
    u.uWindSpeed.value = state.windSpeed;
    u.uWindDir.value.set(
      Math.sin(state.windDirection),
      Math.cos(state.windDirection)
    );
    u.uWaveHeight.value = state.waveHeight;
    u.uFoamCoverage.value = this.effectiveCoverage;
    u.uFoamLifetime.value = state.foamLifetime;
    u.uFoamDecay.value = state.foamDecay;
    u.uFoamAdvection.value = state.foamAdvection;
    u.uFoamFragmentation.value = state.foamFragmentation;
    u.uFreshFoamDuration.value = state.freshFoamDuration;
    u.uMatureFoamDuration.value = state.matureFoamDuration;
    u.uBubbleLifetime.value = state.bubbleLifetime;
    u.uBubbleDiffusion.value = state.bubbleDiffusion;
    u.uWhitecapThreshold.value = state.whitecapThreshold;
    u.uWhitecapIntensity.value = state.whitecapIntensity;
    u.uShoreFoamWidth.value = state.shoreFoamWidth;
    u.uShoreFoamIntensity.value = state.shoreFoamIntensity;

    u.uWavesA.value = spectrum.wavesA;
    u.uWavesB.value = spectrum.wavesB;
    u.uWaveCount.value = spectrum.activeWaveCount;
    u.uWaveGroupStrength.value = state.waveGroupStrength;
    u.uWaveGroupScale.value = state.waveGroupScale;
    u.uCrestSharpness.value = state.crestSharpness;
    u.uWaveAsymmetry.value = state.waveAsymmetry;
    u.uUseFft.value = spectrum.fftEnabled ? 1.0 : 0.0;
    u.uFftStrength.value = fftStrength;
    u.uPauseFoamInjection.value = state.pauseFoamInjection ? 1.0 : 0.0;
    u.uFftDisp0.value = spectrum.dispTex0;
    u.uFftDisp1.value = spectrum.dispTex1;

    this.quadMesh.material = this.simMat;

    if (jumped) {
      const doClearOnly = this.clearOnlyNext || state.pauseFoamInjection;
      this.needsWarmup = false;
      this.clearOnlyNext = false;

      // Clear pingRT cleanly
      u.uClear.value = 1.0;
      renderer.setRenderTarget(this.pingRT);
      renderer.render(this.quadScene, this.quadCamera);
      u.uClear.value = 0.0;

      if (!doClearOnly) {
        // Pre-warm open-ocean/beach history cleanly (legacy rock collision is disabled in V4.2 local mode!)
        const warmupSteps = 6;
        const stepDt = 0.25;
        const startTime = time - warmupSteps * stepDt;
        for (let s = 1; s <= warmupSteps; s++) {
          u.uPrevFoam.value = this.pingRT.texture;
          u.uTime.value = startTime + s * stepDt;
          u.uDelta.value = stepDt;
          renderer.setRenderTarget(this.pongRT);
          renderer.render(this.quadScene, this.quadCamera);
          this.swapPingPong();
        }
      }
    } else {
      const dt = delta !== undefined ? delta : Math.max(0.001, timeDiff);
      if (dt > 0.0005) {
        u.uClear.value = 0.0;
        u.uPrevFoam.value = this.pingRT.texture;
        u.uTime.value = time;
        u.uDelta.value = Math.min(dt, 0.12);
        renderer.setRenderTarget(this.pongRT);
        renderer.render(this.quadScene, this.quadCamera);
        this.swapPingPong();
      }
    }

    this.lastSimTime = time;
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  private swapPingPong(): void {
    const tmp = this.pingRT;
    this.pingRT = this.pongRT;
    this.pongRT = tmp;
  }

  public dispose(): void {
    this.pingRT.dispose();
    this.pongRT.dispose();
    this.foamDetailRT.dispose();
    this.rippleDetailRT.dispose();
    this.noiseTile?.dispose();
    this.bakeNoise?.dispose();
    this.quadMesh.geometry.dispose();
    this.bakeFoamMat.dispose();
    this.bakeRippleMat.dispose();
    this.simMat.dispose();
  }
}
