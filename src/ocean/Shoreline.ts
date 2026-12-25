import * as THREE from 'three';
import noiseGlsl from '../shaders/noise.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import {
  EnvironmentState,
  computeSunDirection,
  kelvinToTint,
} from '../environment/EnvironmentState';
import { FOAM_FIELD_ORIGIN, FOAM_FIELD_SIZE } from './FoamSystem';

export interface CoastalRockDef {
  x: number;
  z: number;
  radius: number;
  height: number;
}

/**
 * Foreground coastal rocks nestled naturally in the lower-left and lower-right shallow surf,
 * leaving the central viewing corridor completely open for web typography and horizon depth.
 */
export const COASTAL_ROCKS: CoastalRockDef[] = [
  { x: -6.8, z: 1.8, radius: 1.55, height: 0.62 },
  { x: -4.9, z: 3.4, radius: 0.85, height: 0.34 },
  { x: 7.4, z: -0.4, radius: 1.85, height: 0.74 },
  { x: 5.6, z: 3.1, radius: 0.95, height: 0.36 },
];

export function getCoastlineZCPU(x: number): number {
  return (
    6.65 +
    Math.sin(x * 0.14 + 0.4) * 0.36 +
    Math.cos(x * 0.31 - 0.8) * 0.18 +
    Math.sin(x * 0.065) * 0.55
  );
}

export function getSeabedHeightCPU(x: number, z: number): number {
  const shoreZ = getCoastlineZCPU(x);
  const distSea = shoreZ - z;
  const beachSlope = -distSea * 0.21;
  const deepDrop = -Math.pow(Math.max(distSea, 0), 1.52) * 0.115;
  const sandbar =
    Math.sin(distSea * 0.65 + Math.sin(x * 0.22) * 1.4) *
    0.06 *
    THREE.MathUtils.smoothstep(distSea, 0, 2.5) *
    (1 - THREE.MathUtils.smoothstep(distSea, 5, 14));

  let h = beachSlope + deepDrop + sandbar;
  for (const r of COASTAL_ROCKS) {
    const dx = x - r.x;
    const dz = z - r.z;
    const d = Math.hypot(dx, dz);
    h += Math.exp(-Math.pow(d / (r.radius * 1.45), 2)) * (r.height * 0.55);
  }
  return h;
}

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * GPU-Baked Seamless Periodic 512x512 Coastal Rock Triplanar Detail Texture:
 * - R: Fine mineral grain & coastal weathering pits
 * - G: Sharp fracture cracks & angular joint seams
 * - B: Sedimentary / volcanic rock bedding strata
 * - A: Combined micro-surface heightfield (for triplanar normal bump & micro-cavity AO)
 */
const BAKE_ROCK_DETAIL_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  float hash1p(vec2 p, float period) {
    vec2 w = mod(p, period);
    vec3 p3 = fract(vec3(w.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec2 hash2p(vec2 p, float period) {
    vec2 w = mod(p, period);
    vec3 p3 = fract(vec3(w.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  float pNoise(vec2 uv, float period) {
    vec2 p = uv * period;
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash1p(i, period), hash1p(i + vec2(1.0, 0.0), period), u.x),
      mix(hash1p(i + vec2(0.0, 1.0), period), hash1p(i + vec2(1.0, 1.0), period), u.x),
      u.y
    );
  }

  // Periodic Voronoi edge distance (F2 - F1) for realistic angular rock joint cracks
  vec2 pVoronoiEdge(vec2 uv, float period) {
    vec2 p = uv * period;
    vec2 n = floor(p);
    vec2 f = fract(p);
    float f1 = 8.0;
    float f2 = 8.0;
    float cid = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 nb = vec2(float(x), float(y));
        vec2 rnd = hash2p(n + nb, period);
        vec2 d = nb + 0.14 + 0.72 * rnd - f;
        float dist = dot(d, d);
        if (dist < f1) {
          f2 = f1;
          f1 = dist;
          cid = rnd.y;
        } else if (dist < f2) {
          f2 = dist;
        }
      }
    }
    return vec2(sqrt(f2) - sqrt(f1), cid);
  }

  void main() {
    // Domain warp for natural geological distortion
    vec2 warp = vec2(
      pNoise(vUv + vec2(0.11, 0.37), 5.0) - 0.5,
      pNoise(vUv + vec2(0.63, 0.21), 5.0) - 0.5
    ) * 0.11;
    vec2 warpFine = vec2(
      pNoise(vUv + vec2(0.41, 0.77), 16.0) - 0.5,
      pNoise(vUv + vec2(0.83, 0.19), 16.0) - 0.5
    ) * 0.032;

    vec2 wUv = vUv + warp + warpFine;

    // 1. Multi-Scale Mineral Grain & Erosion Pits (Channel R)
    float g0 = pNoise(vUv + warp * 0.4, 12.0);
    float g1 = pNoise(vUv + warpFine, 28.0);
    float g2 = pNoise(vUv, 64.0);
    float g3 = pNoise(vUv + vec2(0.37, 0.19), 128.0);
    float finePits = smoothstep(0.24, 0.05, pNoise(vUv + warpFine * 0.8, 44.0));
    float grain = clamp(g0 * 0.22 + g1 * 0.30 + g2 * 0.28 + g3 * 0.20 - finePits * 0.16, 0.0, 1.0);

    // 2. Sparse Geological Joint Fissures (Channel G: natural linear/curved bedding cracks, NO mud-crack Voronoi polygons!)
    float fNoiseA = pNoise(vec2(wUv.x * 1.0, wUv.y * 2.0 + 0.17), 4.0);
    float fNoiseB = pNoise(vec2(wUv.x * 2.0 + 0.43, wUv.y * 1.0), 5.0);
    // Ridged thin fractures where noise crosses 0.5
    float ridgeA = 1.0 - smoothstep(0.0, 0.052, abs(fNoiseA - 0.50));
    float ridgeB = 1.0 - smoothstep(0.0, 0.044, abs(fNoiseB - 0.50));
    // Break fissures into discontinuous segments so they never form closed polygonal nets
    float maskA = smoothstep(0.38, 0.72, pNoise(vUv + vec2(0.22, 0.61), 6.0));
    float maskB = smoothstep(0.46, 0.78, pNoise(vUv + vec2(0.71, 0.14), 8.0));
    float cracks = clamp(ridgeA * maskA * 0.92 + ridgeB * maskB * 0.58, 0.0, 1.0);

    // 3. Stratified Rock Bedding Layers & Weathered Ledges (Channel B)
    float strataCoord = vUv.y * 7.0 + warp.y * 3.8 + (g0 - 0.5) * 0.65;
    float strataA = 0.5 + 0.5 * sin(strataCoord * 6.2831853);
    float strataB = pNoise(vec2(vUv.x * 2.0, vUv.y * 14.0 + warp.y * 4.5), 14.0);
    float strata = clamp(pow(strataA, 1.45) * 0.55 + strataB * 0.45, 0.0, 1.0);

    // 4. Combined Micro-Heightfield (Channel A: broad rock planes + granular mineral grit + subtle strata - recessed fissures)
    float broadShelf = pNoise(wUv, 7.0);
    float heightField = clamp(
      broadShelf * 0.40 +
      grain * 0.44 +
      strata * 0.14 -
      cracks * 0.30,
      0.0,
      1.0
    );

    gl_FragColor = vec4(grain, cracks, strata, heightField);
  }
`;

const COAST_VERT = /* glsl */ `
  attribute float aCavityAO;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vCavityAO;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vCavityAO = aCavityAO;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Wet beach sand shader with dynamic swash wetness & sky reflection
const BEACH_FRAG = /* glsl */ `
  ${noiseGlsl}
  ${lightingGlsl}

  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform vec3 uSunDir;
  uniform float uSunIntensity;
  uniform float uSkyTurbidity;
  uniform float uCloudCoverage;
  uniform float uCloudDensity;
  uniform float uFogDensity;
  uniform float uVisibility;
  uniform float uRainIntensity;
  uniform vec3 uColorTempTint;
  uniform float uLightningFlash;
  uniform vec3 uLightningDir;
  uniform sampler2D uFoamHistoryTex;
  uniform vec2 uFoamFieldOrigin;
  uniform float uFoamFieldSize;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec3 V = normalize(uCameraPos - vWorldPos);
    vec2 xz = vWorldPos.xz;

    float grain1 = fbm2D(xz * 3.8);
    float grain2 = valueNoise2D(xz * 26.0);
    vec3 nd = gradNoise2DDeriv(xz * 14.0);
    vec3 N = normalize(vWorldNormal + vec3(nd.y * 0.055, 0.0, nd.z * 0.055));

    // Combine periodic swash reach with persistent wave-wash memory from Ping-Pong Foam RT
    vec2 histUv = (xz - uFoamFieldOrigin) / uFoamFieldSize;
    float washMem = texture2D(uFoamHistoryTex, clamp(histUv, 0.001, 0.999)).a;
    float swashWave = (sin(uTime * 0.78 + sin(xz.x * 0.19) * 1.4) * 0.5 + 0.5) * 0.16;
    float wetness = smoothstep(0.46 + swashWave + washMem * 0.12, 0.02, vWorldPos.y);
    wetness = clamp(max(wetness, uRainIntensity * 0.90), 0.0, 1.0);

    vec3 drySand = mix(vec3(0.118, 0.104, 0.084), vec3(0.178, 0.158, 0.124), grain1 * 0.68 + grain2 * 0.32);
    vec3 wetSand = drySand * vec3(0.34, 0.36, 0.38);
    vec3 albedo = mix(drySand, wetSand, wetness);

    float globalCloudOcc = smoothstep(0.32, 0.96, uCloudCoverage) * clamp(uCloudDensity * 0.85, 0.0, 1.0);
    float sunVis = clamp(1.0 - globalCloudOcc * 0.9, 0.05, 1.0);
    vec3 sunCol = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * sunVis * uColorTempTint;

    vec3 skyAmbient = computeSkyRadiance(
      vec3(0.0, 0.5, -0.86),
      uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );

    float NdotL = max(dot(N, uSunDir), 0.0);
    float NdotV = max(dot(N, V), 0.001);

    vec3 color = albedo * (skyAmbient * 0.65 + sunCol * NdotL * 0.72 + vec3(0.6, 0.75, 1.0) * uLightningFlash * 0.35);

    if (wetness > 0.05) {
      vec3 R = reflect(-V, N);
      R.y = max(R.y, 0.02);
      vec3 skyRefl = computeSkyRadiance(
        normalize(R), uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
        uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
      );
      float F = fresnelWater(NdotV) * wetness * 0.82;
      color = mix(color, skyRefl, F);

      vec3 H = normalize(uSunDir + V);
      float rough = mix(0.48, 0.09, wetness);
      float spec = distributionGGX(max(dot(N, H), 0.0), rough) * F * 0.12;
      color += sunCol * min(spec, 2.4);
    }

    float dist = length(vWorldPos - uCameraPos);
    color = applyAtmosphereFog(
      color, dist, vWorldPos.y, normalize(vWorldPos - uCameraPos),
      uSunDir, uVisibility, uFogDensity, uRainIntensity,
      uSkyTurbidity, uCloudCoverage, uCloudDensity, uSunIntensity,
      uColorTempTint, uLightningFlash, uLightningDir
    );

    gl_FragColor = vec4(color, 1.0);
  }
`;

/**
 * Photorealism V2 — Triplanar PBR Coastal Rock Material Shader:
 * - 3-Axis World-Space Triplanar sampling of `uRockDetailTex` (strata, fractures, mineral grain, micro-AO)
 * - Triplanar 3D normal perturbation eliminating smooth plastic/polygon look
 * - Natural weathered gray-brown, slate-charcoal, pale salt-mineral flecks & intertidal olive moss
 * - Dynamic 4-zone Wetness Mask driven by water depth, wave-wash splash memory (`uFoamHistoryTex.a`), and drying recovery
 * - Residual foam clinging inside wet intertidal rock crevices!
 */
const ROCK_FRAG = /* glsl */ `
  ${noiseGlsl}
  ${lightingGlsl}

  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform vec3 uSunDir;
  uniform float uSunIntensity;
  uniform float uSkyTurbidity;
  uniform float uCloudCoverage;
  uniform float uCloudDensity;
  uniform float uFogDensity;
  uniform float uVisibility;
  uniform float uRainIntensity;
  uniform float uWaveHeight;
  uniform vec3 uColorTempTint;
  uniform float uLightningFlash;
  uniform vec3 uLightningDir;
  uniform sampler2D uRockDetailTex;
  uniform sampler2D uFoamHistoryTex;
  uniform sampler2D uFoamDetailTex;
  uniform vec2 uFoamFieldOrigin;
  uniform float uFoamFieldSize;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vCavityAO;

  // Sharpened 3-axis Triplanar sampler
  vec4 sampleRockTriplanar(vec3 p, vec3 n, float scale) {
    vec3 w = pow(abs(n), vec3(4.5));
    w /= max(w.x + w.y + w.z, 1e-4);
    vec4 tx = texture2D(uRockDetailTex, p.zy * scale);
    vec4 ty = texture2D(uRockDetailTex, p.xz * scale);
    vec4 tz = texture2D(uRockDetailTex, p.xy * scale);
    return tx * w.x + ty * w.y + tz * w.z;
  }

  // Triplanar 3D surface normal perturbation from Channel A heightfield
  vec3 sampleRockTriplanarNormal(vec3 p, vec3 geomN, float scale, float bumpStrength) {
    vec3 w = pow(abs(geomN), vec3(4.5));
    w /= max(w.x + w.y + w.z, 1e-4);
    float eps = 0.004;

    // X-axis projection (ZY plane)
    float hx0 = texture2D(uRockDetailTex, p.zy * scale).a;
    float hxz = texture2D(uRockDetailTex, p.zy * scale + vec2(eps, 0.0)).a;
    float hxy = texture2D(uRockDetailTex, p.zy * scale + vec2(0.0, eps)).a;
    vec3 gx = vec3(0.0, (hxy - hx0) / eps, (hxz - hx0) / eps);

    // Y-axis projection (XZ plane)
    float hy0 = texture2D(uRockDetailTex, p.xz * scale).a;
    float hyx = texture2D(uRockDetailTex, p.xz * scale + vec2(eps, 0.0)).a;
    float hyz = texture2D(uRockDetailTex, p.xz * scale + vec2(0.0, eps)).a;
    vec3 gy = vec3((hyx - hy0) / eps, 0.0, (hyz - hy0) / eps);

    // Z-axis projection (XY plane)
    float hz0 = texture2D(uRockDetailTex, p.xy * scale).a;
    float hzx = texture2D(uRockDetailTex, p.xy * scale + vec2(eps, 0.0)).a;
    float hzy = texture2D(uRockDetailTex, p.xy * scale + vec2(0.0, eps)).a;
    vec3 gz = vec3((hzx - hz0) / eps, (hzy - hz0) / eps, 0.0);

    vec3 surfGrad = (gx * w.x + gy * w.y + gz * w.z) * (0.014 * bumpStrength);
    // Project gradient onto tangent plane of geomN
    surfGrad -= geomN * dot(surfGrad, geomN);
    return normalize(geomN - surfGrad);
  }

  void main() {
    vec3 V = normalize(uCameraPos - vWorldPos);
    vec3 geomN = normalize(vWorldNormal);

    // Slight strata tilt in rock sampling coordinates for authentic coastal geology
    vec3 rockCoord = vec3(
      vWorldPos.x * 0.96 + vWorldPos.y * 0.22,
      vWorldPos.y * 1.18 - vWorldPos.z * 0.16,
      vWorldPos.z * 0.96
    );

    // Dual-octave Triplanar rock detail (Macro strata/fissures 0.52x + Micro mineral grit 2.4x)
    vec4 mac = sampleRockTriplanar(rockCoord, geomN, 0.52);
    vec4 mic = sampleRockTriplanar(rockCoord + vec3(3.1, 1.7, 5.3), geomN, 2.40);

    // Horizontal boulder crowns read as rough pitted granite, while vertical flanks show layered bedding strata!
    float sideWeight = 1.0 - pow(abs(geomN.y), 1.35);
    float grain  = mac.r * 0.42 + mic.r * 0.58;
    float cracks = clamp((mac.g * 0.65 + mic.g * 0.22) * (0.35 + 0.65 * sideWeight), 0.0, 1.0);
    float strata = mix(grain, mac.b * 0.72 + mic.b * 0.28, sideWeight);

    // 3D perturbed rock normal: granular granite facets on top + geological strata ledges on sides
    vec3 nMacro = sampleRockTriplanarNormal(rockCoord, geomN, 0.52, mix(0.48, 0.92, sideWeight));
    vec3 N = sampleRockTriplanarNormal(rockCoord + vec3(3.1, 1.7, 5.3), nMacro, 2.40, 0.72);

    // =====================================================================
    // 1. NATURAL COASTAL ROCK ALBEDO (Warm Gray-Brown, Slate, Mineral & Moss)
    // =====================================================================
    // Never pitch-black! Linear PBR coastal granite/weathered greywacke-basalt palette:
    vec3 warmGrayBrown = vec3(0.188, 0.168, 0.140);
    vec3 coolSlateGray = vec3(0.108, 0.114, 0.122);
    vec3 paleMineral   = vec3(0.258, 0.244, 0.218);
    vec3 darkCrevice   = vec3(0.055, 0.057, 0.060);

    float macroTint = fbm3D(vWorldPos * 0.95 + vec3(2.4, 0.0, 1.7));
    float midMineral = fbm3D(vWorldPos * 3.8 + vec3(7.1, 2.3, 4.9));
    vec3 dryAlbedo = mix(coolSlateGray, warmGrayBrown, smoothstep(0.22, 0.78, strata * 0.36 + grain * 0.28 + macroTint * 0.22 + midMineral * 0.14));
    // Sun-bleached mineral & dried sea-salt speckles on upper exposed ridges
    float mineralSpeck = smoothstep(0.56, 0.85, mic.r * 0.65 + midMineral * 0.35) * smoothstep(0.10, 0.40, vWorldPos.y) * max(0.0, geomN.y);
    dryAlbedo = mix(dryAlbedo, paleMineral, mineralSpeck * 0.50);
    // Subtle dark recessed joint fissures (never drawn loops)
    dryAlbedo = mix(dryAlbedo, darkCrevice, cracks * 0.38);

    // Subtle dark olive-green intertidal algae/sea-moss band near tidal splash zone (y ~ -0.05..0.22m)
    float tidalZone = smoothstep(0.22, 0.03, abs(vWorldPos.y - 0.07));
    float mossPatch = smoothstep(0.42, 0.76, fbm3D(vWorldPos * 2.5)) * (0.35 + 0.65 * max(0.0, geomN.y));
    vec3 mossAlbedo = vec3(0.048, 0.078, 0.036);
    dryAlbedo = mix(dryAlbedo, mossAlbedo, tidalZone * mossPatch * 0.56);

    // =====================================================================
    // 2. DYNAMIC 4-ZONE WETNESS MASK (Submerged / Splash / Drying Wash / Dry)
    // =====================================================================
    vec2 histUv = (vWorldPos.xz - uFoamFieldOrigin) / uFoamFieldSize;
    vec4 foamHist = texture2D(uFoamHistoryTex, clamp(histUv, 0.001, 0.999));
    float washMemory = foamHist.a; // slowly decaying wave-wash memory (4-8s drying recovery!)
    float nearbySurf = max(foamHist.g, foamHist.b * 0.85);

    // Calibrated wave splash reach so upper crowns of coastal boulders stay visibly DRY & matte in sunny weather
    float wavePhase = 0.5 + 0.5 * sin(uTime * 1.25 - vWorldPos.z * 0.55 + vWorldPos.x * 0.25);
    float liveWaveLine = 0.04 + uWaveHeight * 0.13 * wavePhase + cracks * 0.035;
    float dampMemoryLine = liveWaveLine + washMemory * (0.09 + uWaveHeight * 0.10);

    float submergedMask = smoothstep(0.04, -0.04, vWorldPos.y);
    float activeWetMask = smoothstep(liveWaveLine + 0.045, liveWaveLine - 0.045, vWorldPos.y);
    float dampWashMask  = smoothstep(dampMemoryLine + 0.075, dampMemoryLine - 0.055, vWorldPos.y) * (0.35 + 0.65 * washMemory);

    float wetness = clamp(max(max(submergedMask, activeWetMask * 0.90), max(dampWashMask * 0.62, uRainIntensity * 0.86)), 0.0, 1.0);

    // Porous stone darkens physically when pores fill with water (IOR matching reduces internal grain scatter)
    vec3 wetDarken = mix(vec3(1.0), vec3(0.42, 0.44, 0.46), smoothstep(0.0, 0.78, wetness));
    wetDarken = mix(wetDarken, vec3(0.32, 0.37, 0.40), submergedMask * 0.58);
    vec3 rockAlbedo = dryAlbedo * wetDarken;

    // Spatially varying PBR roughness: upper dry rock is rough matte (~0.88), wet splash film is glossy (~0.19)
    float dryRoughness = clamp(0.84 + (1.0 - grain) * 0.10 + cracks * 0.05, 0.78, 0.96);
    float rockRoughness = mix(dryRoughness, 0.19, pow(wetness, 1.35));

    // Combined Macro Geometry Crevice AO + Triplanar Micro-Crack AO
    float cavityAO = clamp(mix(0.48, 1.0, vCavityAO) * (1.0 - cracks * 0.42) * (0.84 + 0.16 * mac.a), 0.28, 1.0);

    // =====================================================================
    // 3. PHYSICALLY-BASED HEMISPHERE SKY + SUN + OCEAN BOUNCE LIGHTING
    // =====================================================================
    float globalCloudOcc = smoothstep(0.32, 0.96, uCloudCoverage) * clamp(uCloudDensity * 0.85, 0.0, 1.0);
    float sunVis = clamp(1.0 - globalCloudOcc * 0.9, 0.05, 1.0);
    vec3 sunCol = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * sunVis * uColorTempTint;

    vec3 skyZenith = computeSkyRadiance(
      vec3(0.0, 0.85, -0.52),
      uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );
    vec3 skyHorizon = computeSkyRadiance(
      vec3(0.0, 0.18, -0.98),
      uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );

    float NdotL = max(dot(N, uSunDir), 0.0);
    float NdotV = max(dot(N, V), 0.001);

    // Full hemisphere sky diffuse + turquoise-blue ocean bounce light on seaward & overhanging faces!
    float skyUpWeight = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 hemiSky = mix(skyHorizon * 0.72, skyZenith, skyUpWeight);
    vec3 oceanBounce = (skyHorizon * vec3(0.24, 0.50, 0.58) + sunCol * vec3(0.03, 0.12, 0.14) * 0.25) * clamp(0.65 - 0.55 * N.y, 0.0, 1.0);

    vec3 diffuseLight = (hemiSky * 0.96 + oceanBounce * 0.78) * cavityAO
      + sunCol * NdotL * (0.50 + 0.50 * cavityAO) * 0.88
      + vec3(0.65, 0.78, 1.0) * uLightningFlash * 0.48 * cavityAO;

    vec3 color = rockAlbedo * diffuseLight;

    // Dielectric Specular Reflection: matte dry stone has tiny F0 (0.024) & high roughness (zero plastic glare!),
    // while wet splash film gets crisp water-coat Fresnel reflection!
    vec3 R = reflect(-V, N);
    R.y = max(R.y, 0.02);
    vec3 skyRefl = computeSkyRadiance(
      normalize(R), uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );

    float f0 = mix(0.024, 0.0204, wetness);
    float fresnel = f0 + (1.0 - f0) * pow(1.0 - NdotV, 5.0);
    // Attenuate grazing Fresnel heavily on rough dry rock so dry rock NEVER looks like shiny black plastic!
    float envReflMask = fresnel * mix(0.06, 0.74, pow(wetness, 1.45)) * cavityAO;
    color = mix(color, skyRefl, envReflMask);

    vec3 H = normalize(uSunDir + V);
    float NdotH = max(dot(N, H), 0.0);
    float D = distributionGGX(NdotH, rockRoughness);
    float G = geometrySmith(NdotV, max(NdotL, 0.01), rockRoughness);
    float specBRDF = (D * G * fresnel) / max(4.0 * NdotV * max(NdotL, 0.08), 0.06);
    color += sunCol * min(specBRDF * NdotL * mix(0.12, 0.88, wetness), 2.1) * cavityAO;

    // =====================================================================
    // 4. RESIDUAL FOAM TRAPPED IN INTERTIDAL ROCK CREVICES (Waterline Only)
    // =====================================================================
    float distToWaterline = abs(vWorldPos.y - (liveWaveLine - 0.02));
    float creviceBand = smoothstep(0.065, 0.0, distToWaterline);
    float hollowMask = smoothstep(0.55, 0.22, vCavityAO) * 0.75 + cracks * 0.45;
    float creviceTrap = clamp(hollowMask * creviceBand * (0.25 + 0.95 * nearbySurf), 0.0, 1.0);
    if (creviceTrap > 0.16) {
      vec4 bTex = texture2D(uFoamDetailTex, vWorldPos.xz * 3.4);
      float bubbleLace = smoothstep(0.42, 0.82, creviceTrap * (0.40 + 0.80 * bTex.r) - bTex.b * 0.52);
      vec3 crevFoamCol = vec3(0.76, 0.83, 0.86) * (hemiSky * 0.88 + sunCol * (NdotL * 0.45 + 0.15));
      color = mix(color, crevFoamCol, clamp(bubbleLace * 0.75, 0.0, 0.78));
    }

    float dist = length(vWorldPos - uCameraPos);
    color = applyAtmosphereFog(
      color, dist, vWorldPos.y, normalize(vWorldPos - uCameraPos),
      uSunDir, uVisibility, uFogDensity, uRainIntensity,
      uSkyTurbidity, uCloudCoverage, uCloudDensity, uSunIntensity,
      uColorTempTint, uLightningFlash, uLightningDir
    );

    gl_FragColor = vec4(color, 1.0);
  }
`;

// Very faint distant horizon island silhouette dissolved by atmospheric perspective
const ISLAND_FRAG = /* glsl */ `
  ${noiseGlsl}
  ${lightingGlsl}

  uniform vec3 uCameraPos;
  uniform vec3 uSunDir;
  uniform float uSunIntensity;
  uniform float uSkyTurbidity;
  uniform float uCloudCoverage;
  uniform float uCloudDensity;
  uniform float uFogDensity;
  uniform float uVisibility;
  uniform float uRainIntensity;
  uniform vec3 uColorTempTint;
  uniform float uLightningFlash;
  uniform vec3 uLightningDir;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 viewRay = normalize(vWorldPos - uCameraPos);
    float dist = length(vWorldPos - uCameraPos);

    vec3 skyAmbient = computeSkyRadiance(
      vec3(0.0, 0.45, -0.89),
      uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );
    vec3 sunCol = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * (1.0 - uCloudCoverage * 0.78) * uColorTempTint;

    vec3 baseRock = vec3(0.06, 0.075, 0.085);
    vec3 lit = baseRock * (skyAmbient * 0.65 + sunCol * max(dot(N, uSunDir), 0.0) * 0.45);

    vec3 fogged = applyAtmosphereFog(
      lit, dist * 1.35, vWorldPos.y, viewRay,
      uSunDir, uVisibility, uFogDensity + 0.25, uRainIntensity,
      uSkyTurbidity, uCloudCoverage, uCloudDensity, uSunIntensity,
      uColorTempTint, uLightningFlash, uLightningDir
    );

    gl_FragColor = vec4(fogged, 1.0);
  }
`;

/**
 * Builds the foreground wet sandy shoreline, high-subdivision Triplanar PBR coastal rocks
 * with dynamic wave-wash wetness & crevice foam, and faint distant sea-island silhouettes.
 */
export class Shoreline {
  public readonly group = new THREE.Group();

  private readonly beachMat: THREE.ShaderMaterial;
  private readonly rockMat: THREE.ShaderMaterial;
  private readonly islandMat: THREE.ShaderMaterial;
  private readonly rockDetailRT: THREE.WebGLRenderTarget;
  private readonly bakeScene: THREE.Scene;
  private readonly bakeCamera: THREE.OrthographicCamera;
  private readonly bakeMesh: THREE.Mesh;
  private readonly bakeMat: THREE.ShaderMaterial;
  private readonly fallbackBlackTex: THREE.DataTexture;

  private bakedRockTex = false;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();

  constructor() {
    this.fallbackBlackTex = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 0]),
      1,
      1,
      THREE.RGBAFormat
    );
    this.fallbackBlackTex.needsUpdate = true;

    this.rockDetailRT = new THREE.WebGLRenderTarget(512, 512, {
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
    this.rockDetailRT.texture.anisotropy = 8;

    this.bakeScene = new THREE.Scene();
    this.bakeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.bakeMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: BAKE_ROCK_DETAIL_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.bakeMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bakeMat);
    this.bakeScene.add(this.bakeMesh);

    const sharedUniforms = () => ({
      uTime: { value: 0 },
      uCameraPos: { value: new THREE.Vector3() },
      uSunDir: { value: new THREE.Vector3(0, 0.5, -0.86) },
      uSunIntensity: { value: 1.48 },
      uSkyTurbidity: { value: 2.1 },
      uCloudCoverage: { value: 0.28 },
      uCloudDensity: { value: 0.62 },
      uFogDensity: { value: 0.14 },
      uVisibility: { value: 15000 },
      uRainIntensity: { value: 0 },
      uWaveHeight: { value: 0.82 },
      uColorTempTint: { value: new THREE.Color(1, 1, 1) },
      uLightningFlash: { value: 0 },
      uLightningDir: { value: new THREE.Vector3(-0.3, 0.25, -0.9) },
      uRockDetailTex: { value: this.rockDetailRT.texture },
      uFoamHistoryTex: { value: this.fallbackBlackTex },
      uFoamDetailTex: { value: this.fallbackBlackTex },
      uFoamFieldOrigin: { value: FOAM_FIELD_ORIGIN.clone() },
      uFoamFieldSize: { value: FOAM_FIELD_SIZE },
    });

    this.beachMat = new THREE.ShaderMaterial({
      vertexShader: COAST_VERT,
      fragmentShader: BEACH_FRAG,
      uniforms: sharedUniforms(),
    });

    this.rockMat = new THREE.ShaderMaterial({
      vertexShader: COAST_VERT,
      fragmentShader: ROCK_FRAG,
      uniforms: sharedUniforms(),
    });

    this.islandMat = new THREE.ShaderMaterial({
      vertexShader: COAST_VERT,
      fragmentShader: ISLAND_FRAG,
      uniforms: sharedUniforms(),
    });

    this.buildBeachMesh();
    this.buildCoastalRocks();
    this.buildDistantIslands();
  }

  private buildBeachMesh(): void {
    const geo = new THREE.PlaneGeometry(60, 26, 96, 48);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const ao = new Float32Array(pos.count).fill(1.0);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i) + 1.0;
      const y = getSeabedHeightCPU(x, z);
      pos.setXYZ(i, x, y, z);
    }
    geo.setAttribute('aCavityAO', new THREE.BufferAttribute(ao, 1));
    geo.computeVertexNormals();
    this.geometries.push(geo);

    const mesh = new THREE.Mesh(geo, this.beachMat);
    mesh.renderOrder = 0;
    this.group.add(mesh);
  }

  /**
   * High-subdivision (Icosahedron subdivision 6 -> 81,920 tris total across 4 rocks)
   * coastal rock sculpting with stratified bedding shelves, angular fractures, and cavity AO.
   * Eliminates all Low-Poly triangle facets!
   */
  private buildCoastalRocks(): void {
    for (let idx = 0; idx < COASTAL_ROCKS.length; idx++) {
      const r = COASTAL_ROCKS[idx];
      // Subdivision 6 (~20,480 triangles per rock) eliminates visible polygon edges completely
      const baseGeo = new THREE.IcosahedronGeometry(1.0, 6);
      // Weld coincidental vertices so computeVertexNormals produces smooth continuous surface normals!
      const geo = this.weldIndexedGeometry(baseGeo);
      baseGeo.dispose();

      const pos = geo.attributes.position as THREE.BufferAttribute;
      const cavityAO = new Float32Array(pos.count);

      const seed = idx * 37.3 + 11.1;
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);

        // Azimuthal craggy contour matching evaluateRockWaveInteraction in waves.glsl!
        const ang = Math.atan2(vz, vx);
        const contour =
          0.88 +
          Math.sin(ang * 3.0 + idx * 2.1) * 0.16 +
          Math.cos(ang * 5.0 - idx * 1.7) * 0.10 +
          Math.sin(ang * 9.0 + idx * 3.4) * 0.055;

        // Stratified coastal rock bedding ledges + angular fracture cuts + weathered rounding
        const strataCoord = vy * 5.5 + vx * 1.4 - vz * 0.9 + seed;
        const strataLedge = Math.sin(strataCoord) * 0.065 + Math.sin(strataCoord * 2.3) * 0.028;

        const fractureA = 1.0 - Math.abs(Math.sin(vx * 3.4 + vz * 2.9 + seed));
        const fractureB = 1.0 - Math.abs(Math.cos(vx * 6.2 - vz * 5.4 + vy * 3.1 - seed));
        const creviceCut = Math.pow(fractureA, 3.0) * 0.095 + Math.pow(fractureB, 3.5) * 0.055;

        const microBump =
          Math.sin(vx * 13.5 + vy * 11.2 + seed) *
          Math.cos(vz * 14.1 - vy * 9.7) *
          0.022;

        const radialDisp = contour + strataLedge + microBump - creviceCut;
        const scaleX = r.radius * radialDisp;
        const scaleZ = r.radius * radialDisp * 0.86;

        // Natural coastal reef profile: gently terraced flat-ish crown, broad stable base anchored into seabed
        let finalY: number;
        if (vy >= 0) {
          const terrace = Math.pow(vy, 0.76) * (0.94 + strataLedge * 0.85 - creviceCut * 0.9);
          finalY = terrace * r.height;
        } else {
          finalY = vy * r.height * 1.45;
        }

        pos.setXYZ(i, vx * scaleX, finalY, vz * scaleZ);

        // Bake macro crevice & lower-undercut Ambient Occlusion into vertex attribute
        const crevAO = 1.0 - Math.min(0.68, creviceCut * 4.2);
        const baseAO = THREE.MathUtils.smoothstep(finalY, -0.25, 0.18) * 0.32 + 0.68;
        cavityAO[i] = crevAO * baseAO;
      }

      geo.setAttribute('aCavityAO', new THREE.BufferAttribute(cavityAO, 1));
      geo.computeVertexNormals();
      this.geometries.push(geo);

      const mesh = new THREE.Mesh(geo, this.rockMat);
      // Set rotation.y = 0 so world-space azimuthal contour matches waves.glsl rock interaction 1:1!
      mesh.position.set(r.x, -0.16, r.z);
      mesh.renderOrder = 1;
      this.group.add(mesh);
    }
  }

  /**
   * Welds duplicate vertices of non-indexed IcosahedronGeometry so `computeVertexNormals()`
   * generates smooth, crease-free normals across every triangle boundary.
   */
  private weldIndexedGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
    const srcPos = src.attributes.position as THREE.BufferAttribute;
    const map = new Map<string, number>();
    const uniquePositions: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i < srcPos.count; i++) {
      const x = srcPos.getX(i);
      const y = srcPos.getY(i);
      const z = srcPos.getZ(i);
      const key = `${Math.round(x * 1e5)}_${Math.round(y * 1e5)}_${Math.round(z * 1e5)}`;
      let idx = map.get(key);
      if (idx === undefined) {
        idx = uniquePositions.length / 3;
        uniquePositions.push(x, y, z);
        map.set(key, idx);
      }
      indices.push(idx);
    }

    const dst = new THREE.BufferGeometry();
    dst.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(uniquePositions, 3)
    );
    dst.setIndex(indices);
    return dst;
  }

  private buildDistantIslands(): void {
    const islandSpecs = [
      { cx: -1580, cz: -2350, width: 1150, depth: 360, peak: 82, seed: 1.7 },
      { cx: 1850, cz: -2550, width: 920, depth: 320, peak: 58, seed: 4.9 },
    ];

    for (const spec of islandSpecs) {
      const geo = new THREE.PlaneGeometry(spec.width, spec.depth, 64, 16);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position as THREE.BufferAttribute;
      const ao = new Float32Array(pos.count).fill(1.0);

      for (let i = 0; i < pos.count; i++) {
        const lx = pos.getX(i);
        const lz = pos.getZ(i);
        const nx = lx / (spec.width * 0.5);
        const nz = lz / (spec.depth * 0.5);

        const envelope = Math.max(0, 1.0 - nx * nx) * Math.max(0, 1.0 - nz * nz);
        const ridge =
          0.62 +
          0.26 * Math.sin(nx * 4.5 + spec.seed) +
          0.14 * Math.cos(nx * 9.8 - spec.seed * 1.7) +
          0.08 * Math.sin(nx * 17.0 + nz * 4.0);
        const h = Math.pow(envelope, 1.45) * spec.peak * Math.max(0, ridge) - 3.0;
        pos.setY(i, h);
      }

      geo.setAttribute('aCavityAO', new THREE.BufferAttribute(ao, 1));
      geo.computeVertexNormals();
      this.geometries.push(geo);

      const mesh = new THREE.Mesh(geo, this.islandMat);
      mesh.position.set(spec.cx, 0, spec.cz);
      mesh.renderOrder = 0;
      this.group.add(mesh);
    }
  }

  private ensureRockDetailBaked(renderer: THREE.WebGLRenderer): void {
    if (this.bakedRockTex) return;
    this.bakedRockTex = true;

    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.rockDetailRT.texture.anisotropy = maxAniso;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    renderer.setRenderTarget(this.rockDetailRT);
    renderer.render(this.bakeScene, this.bakeCamera);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  public update(
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number,
    renderer?: THREE.WebGLRenderer,
    foamHistoryTex?: THREE.Texture,
    foamDetailTex?: THREE.Texture
  ): void {
    if (renderer) {
      this.ensureRockDetailBaked(renderer);
    }

    computeSunDirection(state.sunElevation, state.sunAzimuth, this.sunDir);
    kelvinToTint(state.colorTemperature, this.colorTint);

    const mats = [this.beachMat, this.rockMat, this.islandMat];
    for (const m of mats) {
      m.uniforms.uTime.value = time;
      m.uniforms.uCameraPos.value.copy(cameraPos);
      m.uniforms.uSunDir.value.copy(this.sunDir);
      m.uniforms.uSunIntensity.value = state.sunIntensity;
      m.uniforms.uSkyTurbidity.value = state.skyTurbidity;
      m.uniforms.uCloudCoverage.value = state.cloudCoverage;
      m.uniforms.uCloudDensity.value = state.cloudDensity;
      m.uniforms.uFogDensity.value = state.fogDensity;
      m.uniforms.uVisibility.value = state.visibility;
      m.uniforms.uRainIntensity.value = state.rainIntensity;
      m.uniforms.uWaveHeight.value = state.waveHeight;
      m.uniforms.uColorTempTint.value.copy(this.colorTint);
      m.uniforms.uLightningFlash.value = state.lightningFlash;
      m.uniforms.uLightningDir.value.copy(state.lightningDirection);

      if (foamHistoryTex && m.uniforms.uFoamHistoryTex) {
        m.uniforms.uFoamHistoryTex.value = foamHistoryTex;
      }
      if (foamDetailTex && m.uniforms.uFoamDetailTex) {
        m.uniforms.uFoamDetailTex.value = foamDetailTex;
      }
    }
  }

  public dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.beachMat.dispose();
    this.rockMat.dispose();
    this.islandMat.dispose();
    this.rockDetailRT.dispose();
    this.bakeMesh.geometry.dispose();
    this.bakeMat.dispose();
    this.fallbackBlackTex.dispose();
  }
}
