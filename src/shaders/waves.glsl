// Multi-scale 4-Level Ocean Wave Synthesis, Bathymetry & Directional Rock Interaction
// Level 1: Deep-ocean periodic Swell (15m - 88m)
// Level 2: JONSWAP directional Wind Gravity Waves (1.4m - 24m) + Dual-Cascade GPU Stockham FFT
// Level 3: Short Gravity-Capillary Surface Ripples (5cm - 100cm)
// Level 4: Millimeter-Centimeter Wind Capillary Waves (mm - 5cm) with RNM & Toksvig filtering

#ifndef MAX_WAVES
#define MAX_WAVES 24
#endif

uniform vec4 uWavesA[MAX_WAVES];
uniform vec4 uWavesB[MAX_WAVES];
uniform int uWaveCount;

// Optional GPU FFT cascade textures (enabled on High quality)
uniform float uUseFft;
uniform sampler2D uFftDisp0;   // Cascade 0 (173m tile): rgb = (dx, dy, dz), a = jacobianFold
uniform sampler2D uFftSlope0;  // Cascade 0: rg = (dH/dx, dH/dz), b = folding
uniform sampler2D uFftDisp1;   // Cascade 1 (29.7m tile): rgb = (dx, dy, dz), a = jacobianFold
uniform sampler2D uFftSlope1;  // Cascade 1: rg = (dH/dx, dH/dz), b = folding
uniform float uFftStrength;

// Foreground coastal rock centers (x, z, radius, height)
uniform vec4 uRocks[4];

// Shared coastal bathymetry: returns seabed elevation Y (negative = underwater, positive = beach)
float getCoastlineZ(float x) {
  return 6.65
    + sin(x * 0.14 + 0.4) * 0.36
    + cos(x * 0.31 - 0.8) * 0.18
    + sin(x * 0.065) * 0.55;
}

// Positive distance seaward from the wet shoreline (0 at shoreline, >0 out at sea, <0 up on beach)
float getShorelineDistance(vec2 xz) {
  return getCoastlineZ(xz.x) - xz.y;
}

float getSeabedHeight(vec2 xz) {
  float distSea = getShorelineDistance(xz);

  // Crisp shallow turquoise shelf (first ~6m) dropping rapidly into deep pelagic ocean
  float beachSlope = -distSea * 0.21;
  float deepDrop = -pow(max(distSea, 0.0), 1.52) * 0.115;

  // Subtle submerged sand ripples in shallow zone
  float sandbar = sin(distSea * 0.65 + sin(xz.x * 0.22) * 1.4) * 0.06 *
    smoothstep(0.0, 2.5, distSea) * smoothstep(14.0, 5.0, distSea);

  float h = beachSlope + deepDrop + sandbar;

  // Raise seabed smoothly around coastal rocks
  for (int i = 0; i < 4; i++) {
    vec2 rPos = uRocks[i].xy;
    float rRad = uRocks[i].z;
    if (rRad > 0.01) {
      float d = length(xz - rPos);
      float rockMound = exp(-pow(d / (rRad * 1.45), 2.0)) * (uRocks[i].w * 0.55);
      h += rockMound;
    }
  }

  return h;
}

float getRestWaterDepth(vec2 xz) {
  return max(0.0, -getSeabedHeight(xz));
}

// Seabed rock contact darkening mask (tight craggy contour, not a wide ring)
float getRockBaseShadow(vec2 xz) {
  float prox = 0.0;
  for (int i = 0; i < 4; i++) {
    float rRad = uRocks[i].z;
    if (rRad > 0.01) {
      vec2 rel = xz - uRocks[i].xy;
      float ang = atan(rel.y, rel.x);
      float jitter = 0.88 + 0.15 * sin(ang * 3.0 + float(i) * 2.1) + 0.09 * cos(ang * 5.0 - float(i) * 1.7);
      float d = length(rel) / max(0.1, rRad * jitter);
      prox = max(prox, smoothstep(1.55, 0.85, d));
    }
  }
  return prox;
}

/**
 * Directional Rock-Water Hydrodynamic Interaction (replaces old uniform radial white ring!):
 * Returns vec4(windwardImpact, leewardSplitWake, creviceTrap, flowDeflectMask)
 */
vec4 evaluateRockWaveInteraction(vec2 xz, vec2 windDir, float time, float crestHeight, float waveHeight) {
  vec2 domWaveDir = normalize(mix(vec2(0.0, 1.0), windDir, 0.55));
  vec2 wavePerp = vec2(-domWaveDir.y, domWaveDir.x);

  float windward = 0.0;
  float leeWake = 0.0;
  float crevice = 0.0;
  float deflect = 0.0;

  for (int i = 0; i < 4; i++) {
    float rRad = uRocks[i].z;
    if (rRad <= 0.01) continue;

    vec2 rel = xz - uRocks[i].xy;
    float distRaw = length(rel);
    if (distRaw > rRad * 3.8) continue;

    float ang = atan(rel.y, rel.x);
    // Multi-harmonic craggy silhouette matching sculpted 3D rock ledges & crevices
    float shapeH1 = sin(ang * 3.0 + float(i) * 2.1) * 0.16;
    float shapeH2 = cos(ang * 5.0 - float(i) * 1.7) * 0.10;
    float shapeCrev = sin(ang * 9.0 + float(i) * 3.4) * 0.065;
    float effRad = rRad * (0.88 + shapeH1 + shapeH2 + shapeCrev);

    vec2 rOut = rel / max(distRaw, 0.001);
    float along = dot(rOut, domWaveDir); // < 0 = windward/seaward impact face; > 0 = leeward shoreward wake
    float across = abs(dot(rOut, wavePerp));

    // Wave surge arrival pulse
    float surge = smoothstep(-0.12, 0.36, crestHeight / max(0.28, waveHeight) + sin(time * 1.35 - float(i) * 1.9) * 0.26);

    // 1. Windward collision zone: dense irregular surf where waves slam into the seaward rock face
    float wwAngle = smoothstep(0.22, -0.58, along);
    float wwDist = smoothstep(effRad * 1.62, effRad * 0.96, distRaw) * smoothstep(effRad * 0.68, effRad * 0.96, distRaw);
    windward += wwAngle * wwDist * (0.42 + 0.78 * surge);

    // 2. Leeward split turbulent V-wake: trails off left & right flanks, leaving a calm dark eddy directly behind center!
    float leeAngle = smoothstep(-0.18, 0.78, along);
    float flankShear = smoothstep(0.16, 0.54, across) * smoothstep(1.02, 0.60, across);
    float wakeReach = smoothstep(effRad * 3.35, effRad * 0.94, distRaw) * smoothstep(effRad * 0.70, effRad * 0.98, distRaw);
    leeWake += leeAngle * flankShear * wakeReach * (0.48 + 0.52 * surge);

    // 3. Trapped foam in rock crevices right along concave rock indentations (shapeCrev < 0)
    float inCrevice = smoothstep(0.02, -0.055, shapeCrev + shapeH2 * 0.35);
    float crevBand = smoothstep(effRad * 1.18, effRad * 0.92, distRaw) * smoothstep(effRad * 0.74, effRad * 0.94, distRaw);
    crevice += inCrevice * crevBand * 0.95;

    deflect = max(deflect, smoothstep(effRad * 2.6, effRad * 0.9, distRaw));
  }

  return vec4(
    clamp(windward, 0.0, 1.4),
    clamp(leeWake, 0.0, 1.2),
    clamp(crevice, 0.0, 1.0),
    clamp(deflect, 0.0, 1.0)
  );
}

// V4.1 Wave Dynamics Uniforms (shared by Vertex & Fragment shaders)
uniform float uWaveGroupStrength;
uniform float uWaveGroupScale;
uniform float uCrestSharpness;
uniform float uWaveAsymmetry;

struct WaveSample {
  vec3 displacement;
  vec3 normal;
  float jacobian;     // J = (1+dDx/dx)(1+dDz/dz) - (dDx/dz)(dDz/dx); < 1.0 = horizontal compression
  float curvature;    // Positive crest sharpness (-Laplacian of elevation)
  float crestHeight;
};

// Continuous drifting Wave Group Envelope (Phase B2):
// Propagates at group velocity (c_g ~ 0.5 * c_p) creating sets of 3-4 larger waves followed by calmer lulls!
// Never breathes the whole ocean uniformly — strictly spatially travelling packets!
float evaluateWaveGroupEnvelope(vec2 worldXZ, float time, vec2 dirA, vec2 dirB) {
  if (uWaveGroupStrength < 0.01) return 1.0;
  float gs = max(0.35, uWaveGroupScale);
  // Two non-commensurate travelling wave-group packets (wavelengths ~68m & ~41m)
  float g1 = 0.5 + 0.5 * sin(dot(worldXZ, dirA) * (0.092 * gs) - time * 0.34 + sin(dot(worldXZ, vec2(-dirA.y, dirA.x)) * 0.038) * 1.8);
  float g2 = 0.5 + 0.5 * sin(dot(worldXZ, dirB) * (0.152 * gs) - time * 0.48 + 2.17);
  float pkt = smoothstep(0.08, 0.92, g1 * 0.62 + g2 * 0.38);
  return mix(1.0, mix(0.48, 1.46, pkt), clamp(uWaveGroupStrength, 0.0, 1.0));
}

// Evaluate Level 1 (Ocean Swell) + Level 2 (Wind Waves + Dual-Cascade GPU Stockham FFT)
// with Wave Groups, Stokes Crest Peaking & Forward-Face Asymmetry!
WaveSample evaluateOceanWaves(vec2 worldXZ, float time, float camDist) {
  WaveSample res;
  res.displacement = vec3(0.0);

  vec3 tangentX = vec3(1.0, 0.0, 0.0);
  vec3 tangentZ = vec3(0.0, 0.0, 1.0);

  float restDepth = getRestWaterDepth(worldXZ);
  float shoreDamp = smoothstep(0.0, 1.45, restDepth);
  // Finite-depth shoaling: waves steepen noticeably as they enter the shallow coastal shelf (0.3m..6m)
  float shoalingBoost = 1.0 + 0.42 * smoothstep(0.25, 1.35, restDepth) * smoothstep(7.5, 1.8, restDepth);

  float distFadeHigh = 1.0 / (1.0 + pow(camDist / 210.0, 1.50));
  float distFadeAll = 1.0 - smoothstep(1600.0, 3450.0, camDist);

  // Drifting wave group envelope aligned with primary swell & dominant wind wave
  vec2 grpDirA = uWavesA[0].xy;
  vec2 grpDirB = uWavesA[2].xy;
  float waveGroup = evaluateWaveGroupEnvelope(worldXZ, time, grpDirA, grpDirB);

  float jxx = 1.0;
  float jzz = 1.0;
  float jxz = 0.0;
  float curv = 0.0;

  float gerstnerGain = mix(1.0, 0.78, uUseFft * uFftStrength);
  float sharpK = clamp(uCrestSharpness, 0.0, 1.2);
  float asymK = clamp(uWaveAsymmetry, 0.0, 1.2);

  for (int i = 0; i < MAX_WAVES; i++) {
    if (i >= uWaveCount) break;

    vec4 wA = uWavesA[i];
    vec4 wB = uWavesB[i];

    vec2 dir = wA.xy;
    float wavelength = wA.z;
    float amp = wA.w;
    if (amp < 0.0005) continue;

    float steep = wB.x;
    float omega = wB.y;
    float phase0 = wB.z;
    float isSwell = wB.w;

    float scaleWeight = mix(gerstnerGain, 1.0, isSwell);
    float k = 6.28318530718 / max(wavelength, 0.25);

    // Apply wave-group amplitude modulation stronger on swells & primary wind waves
    float grpMod = mix(0.65 + 0.35 * waveGroup, waveGroup, isSwell * 0.8 + 0.2);
    float waveDistFade = mix(distFadeHigh, 1.0, isSwell) * distFadeAll;
    float effAmp = amp * scaleWeight * shoreDamp * waveDistFade * grpMod;
    float effSteep = clamp(steep * shoalingBoost * waveDistFade * (0.78 + 0.22 * grpMod), 0.0, 0.90);

    float phase = dot(dir, worldXZ) * k - omega * time + phase0;
    float c = cos(phase);
    float s = sin(phase);
    // Asymmetric forward-face harmonic: steepens leading wave wall & broadens trailing back slope
    float asymPh = 2.0 * phase - 0.65;
    float s2 = sin(asymPh);
    float c2 = cos(asymPh);

    float qA = effSteep / max(k, 0.001);
    float dispH = qA * c;
    float stokesCoeff = 0.24 * sharpK * effSteep;
    float asymCoeff = 0.13 * asymK * effSteep;
    float dispY = effAmp * (s + stokesCoeff * (c * c - 0.5) + asymCoeff * s2);

    res.displacement.x += dir.x * dispH;
    res.displacement.z += dir.y * dispH;
    res.displacement.y += dispY;

    float wa = k * effAmp;
    float qk = effSteep;

    float dx_dx = -dir.x * dir.x * qk * s;
    float dz_dz = -dir.y * dir.y * qk * s;
    float dx_dz = -dir.x * dir.y * qk * s;

    // Exact analytical derivative of higher-order Stokes + asymmetric waveform!
    float dY_dPh = c - 2.0 * stokesCoeff * c * s + 2.0 * asymCoeff * c2;
    float dy_dx = dir.x * wa * dY_dPh;
    float dy_dz = dir.y * wa * dY_dPh;

    tangentX += vec3(dx_dx, dy_dx, dx_dz);
    tangentZ += vec3(dx_dz, dy_dz, dz_dz);

    jxx += dx_dx;
    jzz += dz_dz;
    jxz += dx_dz;

    // Exact negative second derivative (-d²Y/dPh²) for sharp convex breaking crests
    float negD2Y_dPh2 = s + 2.0 * stokesCoeff * (c * c - s * s) + 4.0 * asymCoeff * s2;
    curv += wa * negD2Y_dPh2 * min(k, 1.85) * 0.44;
  }

  // Dual-Cascade GPU Stockham FFT Spectral Waves (High Quality)
  if (uUseFft > 0.5) {
    float fftFade0 = shoreDamp * distFadeAll * uFftStrength * (0.75 + 0.25 * waveGroup);
    float fftFade1 = shoreDamp * distFadeHigh * distFadeAll * uFftStrength * (0.70 + 0.30 * waveGroup);

    vec2 uv0 = worldXZ / 173.0;
    vec2 rotXZ = mat2(0.848, -0.530, 0.530, 0.848) * worldXZ;
    vec2 uv1 = rotXZ / 29.7;

    vec4 d0 = texture2D(uFftDisp0, uv0);
    vec4 s0 = texture2D(uFftSlope0, uv0);
    vec4 d1 = texture2D(uFftDisp1, uv1);
    vec4 s1 = texture2D(uFftSlope1, uv1);

    vec2 d1WorldXZ = mat2(0.848, 0.530, -0.530, 0.848) * d1.xz;
    vec2 s1WorldXZ = mat2(0.848, 0.530, -0.530, 0.848) * s1.rg;

    res.displacement += vec3(d0.x, d0.y, d0.z) * fftFade0;
    res.displacement += vec3(d1WorldXZ.x, d1.y, d1WorldXZ.y) * fftFade1;

    tangentX.y += (s0.r * fftFade0 + s1WorldXZ.x * fftFade1);
    tangentZ.y += (s0.g * fftFade0 + s1WorldXZ.y * fftFade1);

    float fftFold = max(0.0, d0.a * fftFade0 * 0.82 + d1.a * fftFade1 * 0.96);
    jxx -= fftFold * 0.50;
    jzz -= fftFold * 0.50;
    curv += fftFold * 0.92;
  }

  // Shoreline swash surge
  float swashZone = smoothstep(3.2, 0.0, restDepth);
  if (swashZone > 0.001) {
    float swashPhase = time * 0.78 + sin(worldXZ.x * 0.19) * 1.4;
    float swashHeight = (sin(swashPhase) * 0.5 + 0.5) * 0.075 * swashZone;
    res.displacement.y += swashHeight;
  }

  res.normal = normalize(cross(tangentZ, tangentX));
  res.jacobian = jxx * jzz - jxz * jxz;
  res.curvature = curv;
  res.crestHeight = res.displacement.y;
  return res;
}

#ifdef IS_OCEAN_FRAGMENT
/**
 * Fast Low-Cost Macro Wave Height Estimator for Fragment-Level Wave Self-Shadowing (Phase B4):
 * Evaluates the 8 primary swells + FFT Cascade 0 along 3 horizon march steps toward the sun!
 * Returns visibility [0.18..1.0] (1.0 = sunlit crest/face, lower = wave trough shadowed by taller crest).
 */
float sampleMacroHeightFast(vec2 xz, float time) {
  float h = 0.0;
  float grp = evaluateWaveGroupEnvelope(xz, time, uWavesA[0].xy, uWavesA[2].xy);
  for (int i = 0; i < 8; i++) {
    vec4 wA = uWavesA[i];
    vec4 wB = uWavesB[i];
    if (wA.w < 0.001) continue;
    float k = 6.28318530718 / max(wA.z, 0.5);
    float ph = dot(wA.xy, xz) * k - wB.y * time + wB.z;
    h += wA.w * grp * sin(ph);
  }
  if (uUseFft > 0.5) {
    h += texture2D(uFftDisp0, xz / 173.0).y * uFftStrength * 0.85;
  }
  return h;
}

float computeWaveSelfShadow(vec2 worldXZ, float currH, vec3 macroN, vec3 sunDir, float time, float shadowStrength) {
  if (shadowStrength < 0.01) return 1.0;
  vec2 sunXZ = normalize(sunDir.xz + vec2(1e-4));
  float sunSlope = max(sunDir.y, 0.075);

  float maxOcc = 0.0;
  const float stepDists[3] = float[3](3.8, 9.6, 21.5);
  for (int s = 0; s < 3; s++) {
    float d = stepDists[s];
    float hSample = sampleMacroHeightFast(worldXZ + sunXZ * d, time);
    float rayH = currH + d * sunSlope * 0.42;
    float excess = (hSample - rayH) / max(0.35, d * 0.14);
    maxOcc = max(maxOcc, clamp(excess, 0.0, 1.0));
  }

  // Also include local slope self-shadowing (back-facing wave slopes away from sun)
  float backSlopeOcc = smoothstep(0.18, -0.25, dot(macroN, sunDir));
  float occ = clamp(max(maxOcc * 0.85, backSlopeOcc * 0.65), 0.0, 1.0);
  return mix(1.0, 1.0 - occ * 0.72, clamp(shadowStrength, 0.0, 1.2));
}
#endif

#ifdef IS_OCEAN_FRAGMENT
uniform vec4 uDebugFlagsA; // x=enableMacroWave, y=enableMicroWave, z=enableNormalLayerA, w=enableNormalLayerB
uniform vec4 uDebugFlagsB; // x=enableNormalLayerC, y=enableSpecular, z=enableReflection, w=enableRefraction
uniform vec4 uDebugFlagsC; // x=enableCaustics, y=enableFoam

// V4.1 Ocean Surface Micro-Normal, Stochastic Tiling & Spatial Wind Uniforms
uniform float uMicroNormalStrength;
uniform float uMicroNormalScale;
uniform float uNormalDirectionSpread;
uniform float uNormalAnisotropy;
uniform float uNormalWarpStrength;
uniform float uNormalWarpScale;
uniform float uStochasticSampling;
uniform float uLocalWindStrength;
uniform float uLocalWindScale;
uniform float uNormalVariance;
uniform float uSpecularFiltering;
uniform float uMicroNormalQuality;

struct MicroSurfaceResult {
  vec3 normal;          // Unified slope-space combined world normal (Levels 1-5)
  vec3 rippleNormal;    // Macro + Level 3-4 normal
  vec3 microOnlyNormal; // Combined micro-normal only (Levels 3-5, Y-up)
  vec3 layerANormal;    // Individual Normal Layer A (Level 3: Surface Ripples 10-100cm)
  vec3 layerBNormal;    // Individual Normal Layer B (Level 4: Micro Wind Ripples 2-10cm)
  vec3 layerCNormal;    // Individual Normal Layer C (Level 5: Capillary Waves 2-20mm)
  vec2 capillarySlope;  // High-freq capillary slope for discrete sun glints
  float filteredVar;    // Lost sub-pixel slope variance -> Toksvig GGX roughness
  float localWind;      // Multi-scale spatial wind variation field [0.22..1.6]
};

/**
 * 3-Scale Drifting Spatial Wind Variation Field (Phase A2 #5):
 * Produces realistic calm glassy slicks alongside wind-ruffled cat's-paws!
 * - Large gust zones: 25-75m
 * - Medium wind streaks: 4-14m (slightly elongated along windDir)
 * - Local gust puffs: 1.5-4.5m
 */
float evaluateLocalWindField(vec2 worldXZ, float time, vec2 windDir, float windSpeed) {
  vec2 windPerp = vec2(-windDir.y, windDir.x);
  float s = uLocalWindScale;
  float driftSpd = 0.35 + windSpeed * 0.14;

  // Aligned coordinate for elongated wind-streak gusts
  vec2 windCoord = vec2(dot(worldXZ, windPerp), dot(worldXZ, windDir));

  // Scale 1: Large 25-75m gust lanes & calm slick corridors
  float gustLarge = fbm2D(vec2(windCoord.x * 0.024, windCoord.y * 0.015 - time * driftSpd * 0.012) * s + vec2(4.2, 1.9));
  // Scale 2: Medium 4-14m wind cat's-paws
  float gustMed = fbm2D(vec2(windCoord.x * 0.115, windCoord.y * 0.068 - time * driftSpd * 0.048) * s + vec2(17.6, 8.3));
  // Scale 3: Fine 1.5-4.5m local puffs
  float gustFine = valueNoise2D(vec2(windCoord.x * 0.34, windCoord.y * 0.24 - time * driftSpd * 0.11) * s + vec2(31.1, 14.7));

  float rawGust = gustLarge * 0.52 + gustMed * 0.34 + gustFine * 0.14;
  // Create clear contrast between glossy calm slicks (rawGust < 0.36) and ruffled gusts (rawGust > 0.62)
  float shaped = smoothstep(0.18, 0.84, rawGust);
  float varied = mix(0.26, 1.58, shaped);
  return mix(1.0, varied, clamp(uLocalWindStrength, 0.0, 1.2));
}

/**
 * V4.1 Grid-Free 5-Level Ocean Micro-Detail Normal Synthesis (Phase A1 + A2 + A3):
 * - Eliminates cross-hatched diamond tiling via Triangle-Grid Stochastic Sampling + proper R^T slope rotation
 * - Independent per-layer continuous Domain Warping (zero shared swirl)
 * - 3-scale Spatial Wind Variation creating calm glassy slicks & dark wind-ruffled patches
 * - Unified Slope-Space Superposition (exact height-derivative sum in world XZ)
 * - Anisotropic screen-space pixel-footprint LOD (dFdx/dFdy) + Toksvig normal-variance roughness transfer
 */
MicroSurfaceResult evaluateMicroSurfaceDetail(
  vec3 macroN,
  vec2 worldXZ,
  float time,
  float camDist,
  float windSpeed,
  vec2 windDir,
  float surfaceRoughness,
  sampler2D rippleDetailTex
) {
  MicroSurfaceResult res;
  vec2 windPerp = vec2(-windDir.y, windDir.x);
  float windNorm = clamp(windSpeed / 12.5, 0.24, 1.95);
  float aniso = clamp(uNormalAnisotropy + 0.32 * clamp(windSpeed / 18.0, 0.0, 1.0), 0.75, 2.5);
  float scaleAll = max(0.35, uMicroNormalScale);

  // 1. Multi-Scale Spatial Wind Field (affects physical micro-ripple amplitude, density & roughness ONLY)
  float localWind = evaluateLocalWindField(worldXZ, time, windDir, windSpeed);
  res.localWind = localWind;

  // 2. True Anisotropic Screen-Space Pixel Footprint (meters/pixel along minor & major viewing axes)
  vec2 dPdx = dFdx(worldXZ);
  vec2 dPdy = dFdy(worldXZ);
  float footX = length(dPdx);
  float footY = length(dPdy);
  float footMax = max(max(footX, footY), 0.0005);
  float footIso = max(sqrt(footX * footY), 0.0005);
  // Grazing-angle blend favors footMax to crush horizon Moiré while keeping near-vertical crispness
  float pixelFootprint = mix(footIso, footMax, 0.62);

  float filteredVar = 0.0;

  // =========================================================================
  // LAYER A — LEVEL 3: SURFACE RIPPLES (10cm - 100cm)
  // Irrational frequencies + single wind-cone directional spread + independent low-freq domain warp
  // =========================================================================
  vec2 slopeLayerA = vec2(0.0);
  float ampA = (0.12 + 0.21 * windNorm) * (0.76 + surfaceRoughness * 1.05) * (0.52 + 0.48 * localWind);

  // Independent continuous 2D domain warp for Layer A (slowly drifting, zero swirl)
  vec2 warpA = vec2(0.0);
  if (uNormalWarpStrength > 0.01) {
    vec2 wpA = worldXZ * (0.23 * uNormalWarpScale) - windDir * (time * 0.055);
    warpA = vec2(
      fbm2D(wpA + vec2(2.3, 8.7)) - 0.5,
      fbm2D(FBM_ROT * wpA + vec2(14.9, 3.1)) - 0.5
    ) * (0.95 * uNormalWarpStrength);
  }
  vec2 xzA = worldXZ + warpA;

  // 4 strictly non-integer-ratio frequencies (~1.9m, 0.84m, 0.40m, 0.20m) within natural wind cone (NO +-45 grid!)
  const float freqsA[4]   = float[4](0.53, 1.19, 2.47, 4.91);
  const float speedsA[4]  = float[4](1.18, 1.74, 2.49, 3.52);
  const float weightsA[4] = float[4](0.40, 0.33, 0.24, 0.16);
  const float angleBaseA[4] = float[4](0.11, -0.29, 0.47, -0.63);
  int octCountA = uMicroNormalQuality < 0.5 ? 2 : (uMicroNormalQuality < 1.5 ? 3 : 4);

  for (int i = 0; i < 4; i++) {
    if (i >= octCountA) break;
    float f = freqsA[i] * scaleAll;
    float ang = angleBaseA[i] * clamp(uNormalDirectionSpread / 0.58, 0.25, 1.8);
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 dDir = normalize(windDir * ca + windPerp * sa);
    vec2 dPerp = vec2(-dDir.y, dDir.x);

    float localPhaseSpd = speedsA[i] * (0.55 + 0.30 * windNorm + 0.12 * localWind);
    vec2 lp = vec2(
      dot(xzA, dDir) * f - time * localPhaseSpd,
      dot(xzA, dPerp) * f / aniso
    );

    // Anisotropic Nyquist attenuation strictly tied to world pixel footprint!
    float nyquist = 1.0 / (1.0 + pow(pixelFootprint * f * 2.65, 2.15));
    float w = weightsA[i] * ampA;
    filteredVar += (1.0 - nyquist) * w * w * 1.15;

    if (nyquist > 0.015) {
      vec3 gd = gradNoise2DDeriv(lp + vec2(float(i) * 19.7, float(i) * 11.3));
      float sharp = 1.0 + 0.28 * gd.x;
      vec2 gradW = dDir * (gd.y * f * sharp) + dPerp * (gd.z * f / aniso);
      slopeLayerA += gradW * (w * nyquist * 0.38);
    }
  }

  // =========================================================================
  // LAYER B — LEVEL 4: MICRO WIND RIPPLES (2cm - 10cm)
  // Triangle-Grid Stochastic Sampling of grid-free spectral rippleDetailTex.rg + independent warp
  // =========================================================================
  vec2 slopeLayerB = vec2(0.0);
  float ampB = (0.14 + 0.24 * windNorm) * (0.36 + 0.64 * localWind);

  vec2 warpB = vec2(0.0);
  if (uNormalWarpStrength > 0.01 && uMicroNormalQuality > 0.5) {
    vec2 wpB = worldXZ * (0.57 * uNormalWarpScale) - windDir * (time * 0.12) + vec2(37.2, 19.5);
    warpB = vec2(
      valueNoise2D(wpB) - 0.5,
      valueNoise2D(FBM_ROT * wpB + vec2(9.1, 22.4)) - 0.5
    ) * (0.42 * uNormalWarpStrength);
  }
  vec2 xzB = worldXZ + warpB;

  // Align local texture +Y with windDir (so baked wind-cone ripples travel with wind)
  vec2 windUVBase = vec2(dot(xzB, windPerp), dot(xzB, windDir));
  float stochMix = uMicroNormalQuality < 0.5 ? 0.0 : clamp(uStochasticSampling, 0.0, 1.0);
  float spreadCone = clamp(uNormalDirectionSpread, 0.05, 1.35);

  // Sub-layer B1: 2.73m tile (~4-16cm ripples)
  float nyqB1 = 1.0 / (1.0 + pow(pixelFootprint * (1.85 * scaleAll), 2.1));
  if (nyqB1 > 0.015) {
    vec2 uvB1 = vec2(windUVBase.x / (2.73 * aniso * 0.85), windUVBase.y / 2.73) * scaleAll
      - vec2(0.0, time * (0.22 + 0.09 * windNorm));
    vec2 sB1 = sampleSlopeStochastic(rippleDetailTex, uvB1, spreadCone * 0.65, false, stochMix);
    vec2 wSB1 = windPerp * sB1.x + windDir * sB1.y;
    slopeLayerB += wSB1 * (0.19 * ampB * nyqB1);
  }
  filteredVar += (1.0 - nyqB1) * (0.024 * ampB * ampB);

  // Sub-layer B2: 1.17m tile (~2-7cm fine wind ripples, incommensurate ratio 2.73/1.17 = 2.333)
  float nyqB2 = 1.0 / (1.0 + pow(pixelFootprint * (4.15 * scaleAll), 2.2));
  if (nyqB2 > 0.015 && uMicroNormalQuality > 0.5) {
    // Non-orthogonal slight offset angle (+19 deg) + stochastic vertex rotations -> zero diamond weave!
    mat2 rB2 = mat2(0.9455, -0.3256, 0.3256, 0.9455);
    vec2 uvB2 = (rB2 * windUVBase) * (scaleAll / 1.17)
      - vec2(0.07, 1.0) * (time * (0.38 + 0.14 * windNorm));
    vec2 sB2 = sampleSlopeStochastic(rippleDetailTex, uvB2, spreadCone * 0.85, false, stochMix);
    vec2 sB2Aligned = vec2(rB2[0].x * sB2.x + rB2[0].y * sB2.y, rB2[1].x * sB2.x + rB2[1].y * sB2.y);
    vec2 wSB2 = windPerp * sB2Aligned.x + windDir * sB2Aligned.y;
    slopeLayerB += wSB2 * (0.155 * ampB * nyqB2);
  }
  filteredVar += (1.0 - nyqB2) * (0.020 * ampB * ampB);

  // =========================================================================
  // LAYER C — LEVEL 5: CAPILLARY WAVES (2mm - 20mm)
  // Rendered ONLY where pixel footprint resolves mm-cm detail; otherwise conserved as Toksvig roughness!
  // =========================================================================
  vec2 slopeLayerC = vec2(0.0);
  float ampC = (0.10 + 0.20 * clamp(windSpeed / 11.0, 0.16, 1.65)) * (0.28 + 0.72 * localWind);

  vec2 warpC = vec2(0.0);
  if (uNormalWarpStrength > 0.01 && uMicroNormalQuality > 1.5) {
    vec2 wpC = worldXZ * (1.45 * uNormalWarpScale) + windPerp * (time * 0.18) + vec2(71.3, 42.8);
    warpC = vec2(
      valueNoise2D(wpC) - 0.5,
      valueNoise2D(FBM_ROT2 * wpC + vec2(5.4, 16.2)) - 0.5
    ) * (0.16 * uNormalWarpStrength);
  }
  vec2 windUVCap = vec2(dot(worldXZ + warpC, windPerp), dot(worldXZ + warpC, windDir));

  // Sub-layer C1: 0.43m tile (~6-20mm ripples)
  float nyqC1 = 1.0 / (1.0 + pow(pixelFootprint * (11.5 * scaleAll), 2.3));
  if (nyqC1 > 0.02) {
    mat2 rC1 = mat2(0.974, 0.225, -0.225, 0.974);
    vec2 uvC1 = (rC1 * windUVCap) * (scaleAll / 0.43) - vec2(0.0, time * (0.64 + 0.22 * windNorm));
    vec2 sC1 = sampleSlopeStochastic(rippleDetailTex, uvC1, spreadCone * 1.05, true, stochMix);
    vec2 sC1Aligned = vec2(rC1[0].x * sC1.x + rC1[0].y * sC1.y, rC1[1].x * sC1.x + rC1[1].y * sC1.y);
    vec2 wSC1 = windPerp * sC1Aligned.x + windDir * sC1Aligned.y;
    slopeLayerC += wSC1 * (0.15 * ampC * nyqC1);
  }

  // Sub-layer C2: 0.17m tile (~2-8mm finest capillary sparkles — close range only!)
  float nyqC2 = 1.0 / (1.0 + pow(pixelFootprint * (26.0 * scaleAll), 2.4));
  if (nyqC2 > 0.025 && uMicroNormalQuality > 1.5) {
    mat2 rC2 = mat2(0.927, -0.375, 0.375, 0.927);
    vec2 uvC2 = (rC2 * windUVCap) * (scaleAll / 0.17) - vec2(0.0, time * (1.05 + 0.35 * windNorm));
    vec2 sC2 = sampleSlopeStochastic(rippleDetailTex, uvC2, spreadCone * 1.2, true, stochMix);
    vec2 sC2Aligned = vec2(rC2[0].x * sC2.x + rC2[0].y * sC2.y, rC2[1].x * sC2.x + rC2[1].y * sC2.y);
    vec2 wSC2 = windPerp * sC2Aligned.x + windDir * sC2Aligned.y;
    slopeLayerC += wSC2 * (0.125 * ampC * nyqC2);
  }

  // Transfer unresolved millimeter capillary energy into statistical microfacet slope variance!
  filteredVar += (1.0 - nyqC1 * 0.6 - nyqC2 * 0.4) * (0.032 * ampC * ampC);
  filteredVar *= clamp(uNormalVariance, 0.0, 2.0);

  // Store individual layer normals for Phase A Diagnostic Views (05, 06, 07)
  res.layerANormal = normalize(vec3(-slopeLayerA.x, 1.0, -slopeLayerA.y));
  res.layerBNormal = normalize(vec3(-slopeLayerB.x, 1.0, -slopeLayerB.y));
  res.layerCNormal = normalize(vec3(-slopeLayerC.x, 1.0, -slopeLayerC.y));

  // Gate individual layers & overall micro-wave switch
  vec2 sA = slopeLayerA * uDebugFlagsA.z;
  vec2 sB = slopeLayerB * uDebugFlagsA.w;
  vec2 sC = slopeLayerC * uDebugFlagsB.x;

  float microGain = uDebugFlagsA.y * clamp(uMicroNormalStrength, 0.0, 2.0);
  vec2 totalMicroSlope = (sA + sB + sC) * microGain;
  res.microOnlyNormal = normalize(vec3(-totalMicroSlope.x, 1.0, -totalMicroSlope.y));

  // =========================================================================
  // UNIFIED SLOPE-SPACE ACCUMULATION (Phase A3: exact world height-derivative sum!)
  // =========================================================================
  vec2 macroSlope = (-macroN.xz / max(macroN.y, 0.22)) * uDebugFlagsA.x;
  vec2 midSlope = macroSlope + (sA + sB) * microGain;
  vec2 fullSlope = macroSlope + totalMicroSlope;

  res.rippleNormal = normalize(vec3(-midSlope.x, 1.0, -midSlope.y));
  res.normal = normalize(vec3(-fullSlope.x, 1.0, -fullSlope.y));
  res.capillarySlope = (sC + sB * 0.55 + sA * 0.25) * microGain;
  res.filteredVar = filteredVar;
  return res;
}
#endif

// Raindrop circular expanding ripples on the ocean surface + tiny impact highlight
// Returns vec4(rippleSlopeX, rippleSlopeZ, rippleRoughnessBoost, impactSparkle)
vec4 evaluateRainRipples(vec2 worldXZ, float time, float camDist, float rainIntensity) {
  if (rainIntensity < 0.01 || camDist > 52.0) {
    return vec4(0.0);
  }

  float distFade = 1.0 - smoothstep(12.0, 48.0, camDist);
  vec2 totalSlope = vec2(0.0);
  float energy = 0.0;
  float impactSparkle = 0.0;

  for (int layer = 0; layer < 3; layer++) {
    float scale = 1.35 + float(layer) * 0.62;
    vec2 p = worldXZ * scale + vec2(float(layer) * 23.1, float(layer) * 11.7);
    vec2 cell = floor(p);
    vec2 fracP = fract(p);

    for (int oy = -1; oy <= 1; oy++) {
      for (int ox = -1; ox <= 1; ox++) {
        vec2 neighbor = vec2(float(ox), float(oy));
        vec2 id = cell + neighbor;
        vec2 rnd = hash22(id);
        float spawnProb = hash12(id + 41.7);

        if (spawnProb > rainIntensity * 0.92) continue;

        float lifeSpeed = 1.45 + rnd.x * 0.85;
        float t = fract(time * lifeSpeed + rnd.y * 6.283);

        vec2 center = neighbor + 0.15 + 0.70 * hash22(id + floor(time * lifeSpeed + rnd.y));
        vec2 diff = fracP - center;
        float r = length(diff);

        // Crisp, varied micro-crown impact glint right at t in [0.0, 0.06]
        float crownRadius = 0.022 + 0.024 * rnd.x;
        float crown = smoothstep(0.062, 0.008, t) * smoothstep(crownRadius, 0.005, r) * (0.40 + 0.95 * rnd.y);
        impactSparkle += crown;

        float maxRadius = 0.48;
        float waveFront = t * maxRadius;
        float ringWidth = 0.060 + 0.045 * t;
        float distFromFront = r - waveFront;

        float envelope = exp(-pow(distFromFront / ringWidth, 2.0)) * (1.0 - t) * smoothstep(0.0, 0.08, t);
        if (envelope > 0.002) {
          float phase = distFromFront * 54.0;
          // Reduced slope amplitude (0.21 vs 0.34) avoids overly dark/black ring outlines while keeping crisp water rings
          float dRing = -sin(phase) * envelope;
          vec2 dir = diff / max(r, 0.0001);
          totalSlope += dir * dRing * 0.21;
          energy += envelope;
        }
      }
    }
  }

  float strength = distFade * smoothstep(0.0, 0.35, rainIntensity);
  return vec4(
    totalSlope * strength,
    clamp(energy * 0.07 * strength, 0.0, 0.16),
    clamp(impactSparkle * strength, 0.0, 1.5)
  );
}
