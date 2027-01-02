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
#ifdef SEAWAVE_LIGHT_SHADER
const float uUseFft=0.;
#else
uniform float uUseFft;
#endif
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
    smoothstep(0.0, 2.5, distSea) * (1.0 - smoothstep(5.0, 14.0, distSea));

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

// Seabed rock contact darkening mask (legacy fallback only when SDF refraction disabled)
float getRockBaseShadow(vec2 xz) {
  float prox = 0.0;
  for (int i = 0; i < 4; i++) {
    float rRad = uRocks[i].z;
    if (rRad > 0.01) {
      vec2 rel = xz - uRocks[i].xy;
      float ang = atan(rel.y, rel.x);
      float jitter = 0.88 + 0.15 * sin(ang * 3.0 + float(i) * 2.1) + 0.09 * cos(ang * 5.0 - float(i) * 1.7);
      float d = length(rel) / max(0.1, rRad * jitter);
      prox = max(prox, 1.0 - smoothstep(0.85, 1.55, d));
    }
  }
  return prox;
}

/**
 * Legacy Analytical Rock-Water Hydrodynamic Interaction (kept only for fallback when local coast foam is toggled off)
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
    float shapeH1 = sin(ang * 3.0 + float(i) * 2.1) * 0.16;
    float shapeH2 = cos(ang * 5.0 - float(i) * 1.7) * 0.10;
    float shapeCrev = sin(ang * 9.0 + float(i) * 3.4) * 0.065;
    float effRad = rRad * (0.88 + shapeH1 + shapeH2 + shapeCrev);

    vec2 rOut = rel / max(distRaw, 0.001);
    float along = dot(rOut, domWaveDir);
    float across = abs(dot(rOut, wavePerp));

    float surge = smoothstep(-0.12, 0.36, crestHeight / max(0.28, waveHeight) + sin(time * 1.35 - float(i) * 1.9) * 0.26);

    float wwAngle = 1.0 - smoothstep(-0.58, 0.22, along);
    float wwDist = (1.0 - smoothstep(effRad * 0.96, effRad * 1.62, distRaw)) * smoothstep(effRad * 0.68, effRad * 0.96, distRaw);
    windward += wwAngle * wwDist * (0.42 + 0.78 * surge);

    float leeAngle = smoothstep(-0.18, 0.78, along);
    float flankShear = smoothstep(0.16, 0.54, across) * (1.0 - smoothstep(0.60, 1.02, across));
    float wakeReach = (1.0 - smoothstep(effRad * 0.94, effRad * 3.35, distRaw)) * smoothstep(effRad * 0.70, effRad * 0.98, distRaw);
    leeWake += leeAngle * flankShear * wakeReach * (0.48 + 0.52 * surge);

    float inCrevice = 1.0 - smoothstep(-0.055, 0.02, shapeCrev + shapeH2 * 0.35);
    float crevBand = (1.0 - smoothstep(effRad * 0.92, effRad * 1.18, distRaw)) * smoothstep(effRad * 0.74, effRad * 0.94, distRaw);
    crevice += inCrevice * crevBand * 0.95;

    deflect = max(deflect, 1.0 - smoothstep(effRad * 0.9, effRad * 2.6, distRaw));
  }

  return vec4(
    clamp(windward, 0.0, 1.4),
    clamp(leeWake, 0.0, 1.2),
    clamp(crevice, 0.0, 1.0),
    clamp(deflect, 0.0, 1.0)
  );
}

// V4.1 Wave Dynamics Uniforms (shared by Vertex & Fragment shaders)
uniform float uWaveHeight;
uniform float uWaveGroupStrength;
uniform float uWaveGroupScale;
uniform float uCrestSharpness;
uniform float uWaveAsymmetry;

struct WaveSample {
  vec3 displacement;
  vec3 normal;
  float jacobian;     // Analytic estimate of J (actual mesh folding is verified via Jtri in View 45 & A07!)
  float curvature;    // Positive crest sharpness (-Laplacian of elevation)
  float crestHeight;
  float stretchRatio; // Max deformed tangent stretch / compression ratio for diagnostics
  float distFadeHigh; // Distance attenuation for wind waves
  float distFadeAll;  // Distance attenuation for all waves near horizon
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
WaveSample evaluateOceanWavesAt(
  vec2 worldXZ, float time, float camDist, sampler2D displacement0, sampler2D displacement1
) {
  WaveSample res;
  res.displacement = vec3(0.0);

  float restDepth = getRestWaterDepth(worldXZ);
  float shoreDamp = smoothstep(0.0, 1.45, restDepth);
  // Finite-depth shoaling: waves steepen noticeably as they enter the shallow coastal shelf (0.3m..6m)
  float shoalingBoost = 1.0 + 0.30 * smoothstep(0.25, 1.35, restDepth) * (1.0 - smoothstep(1.8, 7.5, restDepth));

  // Smooth monotonic distance attenuation curves (eliminating stage-like horizon layering)
  float distFadeHigh = 1.0 / (1.0 + pow(camDist / 260.0, 1.35));
  float distFadeAll = 1.0 - smoothstep(950.0, 3350.0, camDist);

  // Drifting wave group envelope aligned with primary swell & dominant wind wave
  vec2 grpDirA = uWavesA[0].xy;
  vec2 grpDirB = uWavesA[2].xy;
  float waveGroup = evaluateWaveGroupEnvelope(worldXZ, time, grpDirA, grpDirB);

  vec2 dispXZ = vec2(0.0);
  float dispYTotal = 0.0;
  float dy_dx_total = 0.0;
  float dy_dz_total = 0.0;

  // Track horizontal displacement Jacobian derivatives (dDx/dx, dDz/dz, dDx/dz) separately
  // so we can apply a C1-smooth asymptotic soft-knee limiter before folding (J <= 0) ever occurs!
  float h_xx = 0.0;
  float h_zz = 0.0;
  float h_xz = 0.0;
  float curv = 0.0;

  float gerstnerGain = mix(1.0, 0.78, uUseFft * uFftStrength);
  float horizGerstnerGain = mix(0.92, 0.68, uUseFft * uFftStrength);
  float sharpK = clamp(uCrestSharpness, 0.0, 1.15);
  float asymK = clamp(uWaveAsymmetry, 0.0, 1.15);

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
    float horizWeight = mix(horizGerstnerGain, 0.90, isSwell);
    float k = 6.28318530718 / max(wavelength, 0.25);

    // Apply wave-group amplitude modulation stronger on swells & primary wind waves
    float grpMod = mix(0.65 + 0.35 * waveGroup, waveGroup, isSwell * 0.8 + 0.2);
    float waveDistFade = mix(distFadeHigh, 1.0, isSwell) * distFadeAll;
    float effAmp = amp * scaleWeight * shoreDamp * waveDistFade * grpMod;
    // Bound horizontal steepness smoothly while preserving full vertical wave height `effAmp`!
    float effSteep = clamp(steep * horizWeight * shoalingBoost * waveDistFade * (0.82 + 0.18 * grpMod), 0.0, 0.42);

    float phase = dot(dir, worldXZ) * k - omega * time + phase0;
    float c = cos(phase);
    float s = sin(phase);
    // Asymmetric forward-face harmonic: steepens leading wave wall & broadens trailing back slope
    float asymPh = 2.0 * phase - 0.65;
    float s2 = sin(asymPh);
    float c2 = cos(asymPh);

    float qA = effSteep / max(k, 0.001);
    float dispH = qA * c;
    // Keep sculptural Stokes crest peaking & forward-face asymmetry without vertical needle spikes
    float stokesCoeff = 0.20 * sharpK * min(effSteep * 1.35, 0.48);
    float asymCoeff = 0.12 * asymK * min(effSteep * 1.35, 0.48);
    float dispY = effAmp * (s + stokesCoeff * (c * c - 0.5) + asymCoeff * s2);

    dispXZ.x += dir.x * dispH;
    dispXZ.y += dir.y * dispH;
    dispYTotal += dispY;

    float wa = k * effAmp;
    float qk = effSteep;

    float dx_dx = -dir.x * dir.x * qk * s;
    float dz_dz = -dir.y * dir.y * qk * s;
    float dx_dz = -dir.x * dir.y * qk * s;

    // Exact analytical derivative of higher-order Stokes + asymmetric waveform
    float dY_dPh = c - 2.0 * stokesCoeff * c * s + 2.0 * asymCoeff * c2;
    dy_dx_total += dir.x * wa * dY_dPh;
    dy_dz_total += dir.y * wa * dY_dPh;

    h_xx += dx_dx;
    h_zz += dz_dz;
    h_xz += dx_dz;

    // Exact negative second derivative (-d²Y/dPh²) for convex breaking crests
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

    vec4 d0 = texture2D(displacement0, uv0);
    vec4 s0 = texture2D(uFftSlope0, uv0);
    vec4 d1 = texture2D(displacement1, uv1);
    vec4 s1 = texture2D(uFftSlope1, uv1);

    vec2 d1WorldXZ = mat2(0.848, 0.530, -0.530, 0.848) * d1.xz;
    vec2 s1WorldXZ = mat2(0.848, 0.530, -0.530, 0.848) * s1.rg;

    // Preserve full vertical FFT wave height while moderating combined horizontal displacement
    dispXZ += d0.xz * (fftFade0 * 0.72) + d1WorldXZ * (fftFade1 * 0.68);
    dispYTotal += d0.y * fftFade0 + d1.y * fftFade1;

    dy_dx_total += (s0.r * fftFade0 + s1WorldXZ.x * fftFade1);
    dy_dz_total += (s0.g * fftFade0 + s1WorldXZ.y * fftFade1);

    float fftFold = max(0.0, d0.a * fftFade0 * 0.52 + d1.a * fftFade1 * 0.62);
    h_xx -= fftFold * 0.36;
    h_zz -= fftFold * 0.36;
    curv += fftFold * 0.88;
  }

  // =========================================================================
  // P0 GEOMETRY STABILITY: C1-SMOOTH ASYMPTOTIC JACOBIAN SOFT-KNEE LIMITER
  // Prevents adjacent vertices from ever crossing/folding (J <= 0) on extreme
  // storm crests while preserving 100% of vertical wave height & crest volume!
  // =========================================================================
  float rawJxx = 1.0 + h_xx;
  float rawJzz = 1.0 + h_zz;
  float tr = rawJxx + rawJzz;
  float disc = sqrt(max(0.0, (rawJxx - rawJzz) * (rawJxx - rawJzz) + 4.0 * h_xz * h_xz));
  float lambdaMin = 0.5 * (tr - disc);
  float rawComp = max(0.0, 1.0 - lambdaMin);

  // Smooth hyperbolic tangent saturation: caps maximum horizontal compression at 0.66
  // so minimum Jacobian eigenvalue stays >= 0.34 (det(J) >= 0.26) everywhere — ZERO FOLDING!
  float horizScale = 1.0;
  if (rawComp > 0.001) {
    float x = rawComp / 0.66;
    float e2x = exp(min(2.0 * x, 16.0));
    float tanhX = (e2x - 1.0) / (e2x + 1.0);
    float safeComp = 0.66 * tanhX;
    horizScale = safeComp / rawComp;
  }

  // Apply the exact same smooth scale to horizontal displacement AND horizontal tangent derivatives
  // so displaced geometry and analytical surface normals stay 100% consistent!
  dispXZ *= horizScale;
  h_xx *= horizScale;
  h_zz *= horizScale;
  h_xz *= horizScale;

  // Gently bound extreme vertical slope derivatives (>62 deg) against sub-triangle spikes without shrinking wave height
  vec2 gradY = vec2(dy_dx_total, dy_dz_total);
  float gradMag = length(gradY);
  if (gradMag > 1.35) {
    float cappedMag = 1.35 + 0.55 * (1.0 - exp(-(gradMag - 1.35) / 0.55));
    gradY *= cappedMag / gradMag;
  }

  // Shoreline swash surge
  float swashZone = 1.0 - smoothstep(0.0, 3.2, restDepth);
  if (swashZone > 0.001) {
    float shore = getShorelineDistance(worldXZ);
    vec2 pulse = swashPulse(worldXZ,shore,time,uWaveHeight);
    dispYTotal += pulse.x * swashZone;
    gradY.y -= pulse.y * swashZone * .085;
  }

  vec3 tangentX = vec3(1.0 + h_xx, gradY.x, h_xz);
  vec3 tangentZ = vec3(h_xz, gradY.y, 1.0 + h_zz);

  res.displacement = vec3(dispXZ.x, dispYTotal, dispXZ.y);
  res.normal = normalize(cross(tangentZ, tangentX));
  float safeJ = (1.0 + h_xx) * (1.0 + h_zz) - h_xz * h_xz;
  res.jacobian = safeJ;
  // Preserve pre-clamped crest breaking energy in curvature so storm whitecaps still break richly!
  res.curvature = curv + max(0.0, rawComp - 0.35) * 0.55;
  res.crestHeight = res.displacement.y;
  float lenTx = length(tangentX);
  float lenTz = length(tangentZ);
  float maxLen = max(lenTx, lenTz);
  float minLen = max(min(lenTx, lenTz), 0.15);
  res.stretchRatio = max(maxLen, maxLen / minLen);
  res.distFadeHigh = distFadeHigh;
  res.distFadeAll = distFadeAll;
  return res;
}

WaveSample evaluateOceanWaves(vec2 worldXZ, float time, float camDist) {
  return evaluateOceanWavesAt(worldXZ, time, camDist, uFftDisp0, uFftDisp1);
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
#ifdef SEAWAVE_BACKGROUND
const vec4 uDebugFlagsA = vec4(1.);
const vec4 uDebugFlagsB = vec4(1.);
const vec4 uDebugFlagsC = vec4(1., 1., 0., 0.);
#else
uniform vec4 uDebugFlagsA; // x=enableMacroWave, y=enableMicroWave, z=enableNormalLayerA, w=enableNormalLayerB
uniform vec4 uDebugFlagsB; // x=enableNormalLayerC, y=enableSpecular, z=enableReflection, w=enableRefraction
uniform vec4 uDebugFlagsC; // x=enableCaustics, y=enableFoam
#endif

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
#ifdef SEAWAVE_LIGHT_SHADER
const float uMicroNormalQuality=0.;
#else
uniform float uMicroNormalQuality;
#endif

// V4.1.1 Close-Range Micro-Detail Physical Uniforms
uniform float uMicroDetailStrength;
uniform float uMicroDetailScale;
uniform float uMicroDetailFiltering;
uniform float uNormalVarianceStrength;
uniform float uDomainWarpStrength;
uniform float uSurfaceDetailSharpness;

struct MicroSurfaceResult {
  vec3 normal;          // Unified slope-space combined world normal (Levels 1-5)
  vec3 rippleNormal;    // Macro + Level 3-4 normal
  vec3 microOnlyNormal; // Combined micro-normal only (Levels 3-5, Y-up)
  vec3 layerANormal;    // Individual Normal Layer A (30-100cm main small wavelets)
  vec3 layerBNormal;    // Individual Normal Layer B (8-30cm medium local wind ripples)
  vec3 layerCNormal;    // Individual Normal Layer C (2-8cm fine breeze & capillary ripples)
  vec2 capillarySlope;  // High-freq capillary slope for discrete sun glints
  float filteredVar;    // Lost sub-pixel slope variance -> Toksvig GGX roughness
  float localWind;      // Multi-scale spatial wind variation field [0.22..1.6]
};

/**
 * 3-Scale Drifting Spatial Wind Variation Field:
 * Produces realistic calm glassy slicks alongside wind-ruffled cat's-paws.
 */
float evaluateLocalWindField(vec2 worldXZ, float time, vec2 windDir, float windSpeed) {
  vec2 windPerp = vec2(-windDir.y, windDir.x);
  float s = uLocalWindScale;
  float driftSpd = 0.35 + windSpeed * 0.14;

  vec2 windCoord = vec2(dot(worldXZ, windPerp), dot(worldXZ, windDir));

  float gustLarge = fbm2D(vec2(windCoord.x * 0.024, windCoord.y * 0.015 - time * driftSpd * 0.012) * s + vec2(4.2, 1.9));
  float gustMed = fbm2D(vec2(windCoord.x * 0.115, windCoord.y * 0.068 - time * driftSpd * 0.048) * s + vec2(17.6, 8.3));
  float gustFine = valueNoise2D(vec2(windCoord.x * 0.34, windCoord.y * 0.24 - time * driftSpd * 0.11) * s + vec2(31.1, 14.7));

  float rawGust = gustLarge * 0.52 + gustMed * 0.34 + gustFine * 0.14;
  float shaped = smoothstep(0.18, 0.84, rawGust);
  float varied = mix(0.32, 1.54, shaped);
  return mix(1.0, varied, clamp(uLocalWindStrength, 0.0, 1.2));
}

/**
 * V4.1.1 Grid-Free Crisp Multi-Scale Ocean Micro-Detail Normal Synthesis:
 * - Target physical bands: 30-100cm (Layer A), 8-30cm (Layer B), 2-8cm (Layer C), sub-pixel mm -> Toksvig roughness
 * - Explicit textureGrad stochastic sampling eliminates mipmap blur across simplex boundaries
 * - Lagrangian + slope-arc surface coordinate eliminates vertical micro-ripple streaking on steep storm wave walls
 * - Controlled domain warp & physical crest sharpening prevent cloudy/painterly low-frequency mush
 * - Physically calibrated Toksvig normal variance transfers unresolved far/grazing energy smoothly into GGX roughness
 */
MicroSurfaceResult evaluateMicroSurfaceDetail(
  vec3 macroN,
  vec3 worldPos,
  vec2 restXZ,
  float time,
  float camDist,
  float windSpeed,
  vec2 windDir,
  float surfaceRoughness,
  sampler2D rippleDetailTex
) {
  MicroSurfaceResult res;
  vec2 windPerp = vec2(-windDir.y, windDir.x);
  float windNorm = clamp(windSpeed / 11.5, 0.34, 1.95);
  float aniso = clamp(uNormalAnisotropy + 0.34 * clamp(windSpeed / 16.0, 0.0, 1.0), 0.85, 2.5);
  float scaleAll = max(0.35, uMicroNormalScale * uMicroDetailScale);
  float filterScale = clamp(uMicroDetailFiltering, 0.2, 2.5);
  float warpGain = clamp(uNormalWarpStrength * uDomainWarpStrength * 1.45, 0.0, 1.5);
  float sharpness = clamp(uSurfaceDetailSharpness, 0.2, 2.0);
  float gradScale = mix(0.62, 1.25, clamp(filterScale * 0.5, 0.0, 1.0));

  // Deformation-aware surface coordinate: Lagrangian `restXZ` + gentle arc extension on steep storm wave walls
  vec2 slopeXZ = macroN.xz;
  float slopeLen = length(slopeXZ);
  vec2 slopeDir = slopeLen > 0.001 ? (slopeXZ / slopeLen) : windDir;
  float steepWallMix = smoothstep(0.95, 0.52, macroN.y);
  vec2 surfXZ = restXZ + slopeDir * (worldPos.y * 0.48 * steepWallMix);

  // 1. Multi-Scale Spatial Wind Field (affects physical micro-ripple amplitude, density & roughness ONLY)
  float localWind = evaluateLocalWindField(surfXZ, time, windDir, windSpeed);
  res.localWind = localWind;

  // 2. True Anisotropic Screen-Space Pixel Footprint (meters/pixel)
  vec2 dPdx = dFdx(surfXZ);
  vec2 dPdy = dFdy(surfXZ);
  float footX = length(dPdx);
  float footY = length(dPdy);
  float footMax = max(max(footX, footY), 0.0005);
  float footIso = max(sqrt(footX * footY), 0.0005);
  // Balanced isotropic/grazing footprint: keeps close-range 2-30cm ripples razor-crisp while eliminating horizon Moiré!
  float pixelFootprint = mix(footIso, footMax, 0.44) * filterScale;

  float filteredVar = 0.0;

  // =========================================================================
  // LAYER A — 30cm - 100cm MAIN SMALL SURFACE WAVELETS
  // Crisp wind-elongated wavelets (wavelengths ~105cm, 58cm, 34cm, 21cm) with gentle domain warp (zero cloudy blobs!)
  // =========================================================================
  vec2 slopeLayerA = vec2(0.0);
  float ampA = (0.14 + 0.22 * windNorm) * (0.78 + surfaceRoughness * 0.95) * (0.56 + 0.44 * localWind);

  vec2 warpA = vec2(0.0);
  if (warpGain > 0.01) {
    vec2 wpA = surfXZ * (0.31 * uNormalWarpScale) - windDir * (time * 0.06);
    warpA = vec2(
      fbm2D(wpA + vec2(2.3, 8.7)) - 0.5,
      fbm2D(FBM_ROT * wpA + vec2(14.9, 3.1)) - 0.5
    ) * (0.32 * warpGain);
  }
  vec2 xzA = surfXZ + warpA;

  // 4 non-integer-ratio frequencies focused strictly on 20cm-105cm wind wavelets (no muddy 2m low-freq blobs!)
  const float freqsA[4]   = float[4](0.95, 1.73, 3.07, 4.91);
  const float speedsA[4]  = float[4](1.45, 2.02, 2.78, 3.65);
  const float weightsA[4] = float[4](0.28, 0.30, 0.28, 0.22);
  const float angleBaseA[4] = float[4](0.10, -0.26, 0.42, -0.56);
  int octCountA = uMicroNormalQuality < 0.5 ? 2 : (uMicroNormalQuality < 1.5 ? 3 : 4);

  for (int i = 0; i < 4; i++) {
    if (i >= octCountA) break;
    float f = freqsA[i] * scaleAll;
    float ang = angleBaseA[i] * clamp(uNormalDirectionSpread / 0.58, 0.25, 1.6);
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 dDir = normalize(windDir * ca + windPerp * sa);
    vec2 dPerp = vec2(-dDir.y, dDir.x);

    float localPhaseSpd = speedsA[i] * (0.55 + 0.30 * windNorm + 0.12 * localWind);
    vec2 lp = vec2(
      dot(xzA, dDir) * f - time * localPhaseSpd,
      dot(xzA, dPerp) * f / (aniso * 1.15)
    );

    float nyquist = 1.0 / (1.0 + pow(pixelFootprint * f * 1.85, 2.05));
    // Higher octaves scale subtly with physical surfaceDetailSharpness
    float octSharpGain = mix(1.0, 0.85 + 0.32 * sharpness, float(i) / 3.0);
    float w = weightsA[i] * ampA * octSharpGain;
    // Physical slope variance lost to Nyquist filtering: var(slope) ~ (w * f_eff)^2
    filteredVar += (1.0 - nyquist) * (w * w) * 0.48;

    if (nyquist > 0.015) {
      vec3 gd = gradNoise2DDeriv(lp + vec2(float(i) * 19.7, float(i) * 11.3));
      float crestSharp = 1.0 + (0.32 * sharpness) * gd.x;
      vec2 gradW = dDir * (gd.y * f * crestSharp) + dPerp * (gd.z * f / (aniso * 1.15));
      slopeLayerA += gradW * (w * nyquist * 0.30);
    }
  }

  // =========================================================================
  // LAYER B — 8cm - 30cm MEDIUM LOCAL WIND RIPPLES
  // Explicit textureGrad Triangle-Grid Stochastic Sampling of 1024x1024 rippleDetailTex.rg
  // =========================================================================
  vec2 slopeLayerB = vec2(0.0);
  float ampB = (0.24 + 0.28 * windNorm) * (0.44 + 0.56 * localWind) * (0.76 + 0.24 * sharpness);

  vec2 warpB = vec2(0.0);
  if (warpGain > 0.01 && uMicroNormalQuality > 0.5) {
    vec2 wpB = surfXZ * (0.68 * uNormalWarpScale) - windDir * (time * 0.14) + vec2(37.2, 19.5);
    warpB = vec2(
      valueNoise2D(wpB) - 0.5,
      valueNoise2D(FBM_ROT * wpB + vec2(9.1, 22.4)) - 0.5
    ) * (0.18 * warpGain);
  }
  vec2 xzB = surfXZ + warpB;

  vec2 windUVBase = vec2(dot(xzB, windPerp), dot(xzB, windDir));
  float stochMix = uMicroNormalQuality < 0.5 ? 0.0 : clamp(uStochasticSampling, 0.0, 1.0);
  float spreadCone = clamp(uNormalDirectionSpread, 0.05, 1.25);

  // Sub-layer B1: 1.73m tile (~10-30cm medium ripples)
  float nyqB1 = 1.0 / (1.0 + pow(pixelFootprint * (1.55 * scaleAll), 2.0));
  if (nyqB1 > 0.012) {
    vec2 uvB1 = vec2(windUVBase.x / (1.73 * aniso * 0.88), windUVBase.y / 1.73) * scaleAll
      - vec2(0.0, time * (0.28 + 0.11 * windNorm));
    vec2 sB1 = sampleSlopeStochastic(rippleDetailTex, uvB1, spreadCone * 0.62, false, stochMix, gradScale);
    vec2 wSB1 = windPerp * sB1.x + windDir * sB1.y;
    slopeLayerB += wSB1 * (0.34 * ampB * nyqB1);
  }
  filteredVar += (1.0 - nyqB1) * (0.068 * ampB * ampB);

  // Sub-layer B2: 0.83m tile (~6-16cm fine-medium wind ripples, irrational ratio 1.73/0.83 = 2.084)
  float nyqB2 = 1.0 / (1.0 + pow(pixelFootprint * (3.15 * scaleAll), 2.05));
  if (nyqB2 > 0.012 && uMicroNormalQuality > 0.5) {
    mat2 rB2 = mat2(0.9511, -0.3090, 0.3090, 0.9511); // +18 deg offset -> zero orthogonal diamond weave
    vec2 uvB2 = (rB2 * windUVBase) * (scaleAll / 0.83)
      - vec2(0.06, 1.0) * (time * (0.46 + 0.16 * windNorm));
    vec2 sB2 = sampleSlopeStochastic(rippleDetailTex, uvB2, spreadCone * 0.78, false, stochMix, gradScale);
    vec2 sB2Aligned = vec2(rB2[0].x * sB2.x + rB2[0].y * sB2.y, rB2[1].x * sB2.x + rB2[1].y * sB2.y);
    vec2 wSB2 = windPerp * sB2Aligned.x + windDir * sB2Aligned.y;
    slopeLayerB += wSB2 * (0.28 * ampB * nyqB2);
  }
  filteredVar += (1.0 - nyqB2) * (0.056 * ampB * ampB);

  // =========================================================================
  // LAYER C — 2cm - 8cm CRISP MICRO BREEZE RIPPLES + SUB-PIXEL CAPILLARY VARIANCE
  // Explicit textureGrad sampling of 1024x1024 rippleDetailTex.ba; unresolved energy -> Toksvig roughness!
  // =========================================================================
  vec2 slopeLayerC = vec2(0.0);
  float ampC = (0.20 + 0.26 * clamp(windSpeed / 10.5, 0.25, 1.70)) * (0.38 + 0.62 * localWind) * (0.68 + 0.32 * sharpness);

  vec2 warpC = vec2(0.0);
  if (warpGain > 0.01 && uMicroNormalQuality > 1.5) {
    vec2 wpC = surfXZ * (1.65 * uNormalWarpScale) + windPerp * (time * 0.20) + vec2(71.3, 42.8);
    warpC = vec2(
      valueNoise2D(wpC) - 0.5,
      valueNoise2D(FBM_ROT2 * wpC + vec2(5.4, 16.2)) - 0.5
    ) * (0.075 * warpGain);
  }
  vec2 windUVCap = vec2(dot(surfXZ + warpC, windPerp), dot(surfXZ + warpC, windDir));

  // Sub-layer C1: 0.41m tile (~3.5-8cm crisp breeze micro-ripples)
  float nyqC1 = 1.0 / (1.0 + pow(pixelFootprint * (6.8 * scaleAll), 2.15));
  if (nyqC1 > 0.015) {
    mat2 rC1 = mat2(0.974, 0.225, -0.225, 0.974);
    vec2 uvC1 = (rC1 * windUVCap) * (scaleAll / 0.41) - vec2(0.0, time * (0.72 + 0.24 * windNorm));
    vec2 sC1 = sampleSlopeStochastic(rippleDetailTex, uvC1, spreadCone * 0.92, true, stochMix, gradScale);
    vec2 sC1Aligned = vec2(rC1[0].x * sC1.x + rC1[0].y * sC1.y, rC1[1].x * sC1.x + rC1[1].y * sC1.y);
    vec2 wSC1 = windPerp * sC1Aligned.x + windDir * sC1Aligned.y;
    slopeLayerC += wSC1 * (0.28 * ampC * nyqC1);
  }

  // Sub-layer C2: 0.19m tile (~1.5-4cm finest breeze wavelets — close-range crispness!)
  float nyqC2 = 1.0 / (1.0 + pow(pixelFootprint * (14.5 * scaleAll), 2.25));
  if (nyqC2 > 0.015 && uMicroNormalQuality > 1.5) {
    mat2 rC2 = mat2(0.927, -0.375, 0.375, 0.927);
    vec2 uvC2 = (rC2 * windUVCap) * (scaleAll / 0.19) - vec2(0.0, time * (1.15 + 0.36 * windNorm));
    vec2 sC2 = sampleSlopeStochastic(rippleDetailTex, uvC2, spreadCone * 1.08, true, stochMix, gradScale);
    vec2 sC2Aligned = vec2(rC2[0].x * sC2.x + rC2[0].y * sC2.y, rC2[1].x * sC2.x + rC2[1].y * sC2.y);
    vec2 wSC2 = windPerp * sC2Aligned.x + windDir * sC2Aligned.y;
    slopeLayerC += wSC2 * (0.22 * ampC * nyqC2);
  }

  // Transfer unresolved millimeter/centimeter capillary slope energy smoothly into Toksvig GGX roughness!
  // Includes an analytical millimeter capillary floor + Nyquist-filtered variance from Layers A, B, C.
  float mmCapillaryVar = (0.008 + 0.022 * windNorm * (0.4 + 0.6 * localWind)) * smoothstep(2.0, 22.0, camDist);
  filteredVar += (1.0 - nyqC1 * 0.55 - nyqC2 * 0.45) * (0.085 * ampC * ampC) + mmCapillaryVar;
  filteredVar *= clamp(uNormalVariance * uNormalVarianceStrength, 0.0, 3.0);

  // Store individual layer normals for Diagnostic Views (05, 06, 07)
  res.layerANormal = normalize(vec3(-slopeLayerA.x, 1.0, -slopeLayerA.y));
  res.layerBNormal = normalize(vec3(-slopeLayerB.x, 1.0, -slopeLayerB.y));
  res.layerCNormal = normalize(vec3(-slopeLayerC.x, 1.0, -slopeLayerC.y));

  // Gate individual layers & overall micro-wave switch
  vec2 sA = slopeLayerA * uDebugFlagsA.z;
  vec2 sB = slopeLayerB * uDebugFlagsA.w;
  vec2 sC = slopeLayerC * uDebugFlagsB.x;

  float microGain = uDebugFlagsA.y * clamp(uMicroNormalStrength * uMicroDetailStrength, 0.0, 2.5);
  vec2 totalMicroSlope = (sA + sB + sC) * microGain;
  res.microOnlyNormal = normalize(vec3(-totalMicroSlope.x, 1.0, -totalMicroSlope.y));

  // =========================================================================
  // UNIFIED SLOPE-SPACE ACCUMULATION (exact world height-derivative sum)
  // =========================================================================
  vec2 macroSlope = (-macroN.xz / max(macroN.y, 0.24)) * uDebugFlagsA.x;
  vec2 midSlope = macroSlope + (sA + sB) * microGain;
  vec2 fullSlope = macroSlope + totalMicroSlope;

  res.rippleNormal = normalize(vec3(-midSlope.x, 1.0, -midSlope.y));
  res.normal = normalize(vec3(-fullSlope.x, 1.0, -fullSlope.y));
  res.capillarySlope = (sC + sB * 0.62 + sA * 0.28) * microGain;
  res.filteredVar = filteredVar;
  return res;
}
#endif

// Raindrop circular expanding ripples on the ocean surface + tiny impact highlight
// Returns vec4(rippleSlopeX, rippleSlopeZ, rippleRoughnessBoost, impactSparkle)
vec4 evaluateRainRipples(vec2 worldXZ, float time, float camDist, float rainIntensity) {
  if (rainIntensity < 0.01 || camDist >= 48.0) {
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

    // Centers lie in [0.15, 0.85] of each cell. On each axis the farther
    // neighbor is >= 0.65 away, beyond both the crown and the active ring.
    // With u = 1 - t, the envelope there is at most
    // u * exp(-((0.17 + 0.48*u)/0.105)^2) < 0.00181 (cutoff 0.002).
    // Keep the original summation order in the remaining 2x2 neighborhood.
    vec2 first = step(vec2(0.5), fracP) - 1.0;
    int cells = uGridCounts.y;
    for (int oy = 0; oy < cells; oy++) {
      for (int ox = 0; ox < cells; ox++) {
        vec2 neighbor = first + vec2(float(ox), float(oy));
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
