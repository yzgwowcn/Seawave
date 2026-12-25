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

struct WaveSample {
  vec3 displacement;
  vec3 normal;
  float jacobian;     // J = (1+dDx/dx)(1+dDz/dz) - (dDx/dz)(dDz/dx); < 1.0 = horizontal compression
  float curvature;    // Positive crest sharpness (-Laplacian of elevation)
  float crestHeight;
};

// Evaluate Level 1 (Ocean Swell) + Level 2 (Wind Waves + Dual-Cascade GPU Stockham FFT)
WaveSample evaluateOceanWaves(vec2 worldXZ, float time, float camDist) {
  WaveSample res;
  res.displacement = vec3(0.0);

  vec3 tangentX = vec3(1.0, 0.0, 0.0);
  vec3 tangentZ = vec3(0.0, 0.0, 1.0);

  float restDepth = getRestWaterDepth(worldXZ);
  float shoreDamp = smoothstep(0.0, 1.45, restDepth);
  float shoalingBoost = 1.0 + 0.30 * smoothstep(0.2, 1.2, restDepth) * smoothstep(6.5, 2.0, restDepth);

  float distFadeHigh = 1.0 / (1.0 + pow(camDist / 195.0, 1.55));
  float distFadeAll = 1.0 - smoothstep(1600.0, 3450.0, camDist);

  float jxx = 1.0;
  float jzz = 1.0;
  float jxz = 0.0;
  float curv = 0.0;

  float gerstnerGain = mix(1.0, 0.74, uUseFft * uFftStrength);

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

    float waveDistFade = mix(distFadeHigh, 1.0, isSwell) * distFadeAll;
    float effAmp = amp * scaleWeight * shoreDamp * waveDistFade;
    float effSteep = clamp(steep * shoalingBoost * waveDistFade, 0.0, 0.88);

    float phase = dot(dir, worldXZ) * k - omega * time + phase0;
    float c = cos(phase);
    float s = sin(phase);

    float qA = effSteep / max(k, 0.001);
    float dispH = qA * c;
    float dispY = effAmp * (s + 0.15 * effSteep * (c * c - 0.5));

    res.displacement.x += dir.x * dispH;
    res.displacement.z += dir.y * dispH;
    res.displacement.y += dispY;

    float wa = k * effAmp;
    float qk = effSteep;

    float dx_dx = -dir.x * dir.x * qk * s;
    float dz_dz = -dir.y * dir.y * qk * s;
    float dx_dz = -dir.x * dir.y * qk * s;

    float dy_dx = dir.x * wa * (c - 0.30 * effSteep * c * s);
    float dy_dz = dir.y * wa * (c - 0.30 * effSteep * c * s);

    tangentX += vec3(dx_dx, dy_dx, dx_dz);
    tangentZ += vec3(dx_dz, dy_dz, dz_dz);

    jxx += dx_dx;
    jzz += dz_dz;
    jxz += dx_dz;

    // Crest curvature (-d²y/dx² - d²y/dz²), positive on sharp convex wave peaks
    curv += wa * (s - 0.30 * effSteep * (c * c - s * s)) * min(k, 1.85) * 0.42;
  }

  // Dual-Cascade GPU Stockham FFT Spectral Waves (High Quality)
  if (uUseFft > 0.5) {
    float fftFade0 = shoreDamp * distFadeAll * uFftStrength;
    float fftFade1 = shoreDamp * distFadeHigh * distFadeAll * uFftStrength;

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
struct MicroSurfaceResult {
  vec3 normal;          // RNM-combined 4-level world normal
  vec3 rippleNormal;    // Level 3 (5-100cm) normal
  vec2 capillarySlope;  // Level 4 (mm-cm) high-freq capillary slope for sun glints
  float filteredVar;    // Lost sub-pixel slope variance -> Toksvig GGX roughness
};

/**
 * 4-Level Ocean Micro-Detail Normal Synthesis (Fragment Shader):
 * Combines Level 1+2 Macro Normal with:
 * - Level 3: Surface Ripples (5cm - 100cm) via crossed dispersive gradient-noise wavelets + mipmapped rippleDetailTex.rg
 * - Level 4: Capillary Waves (mm - 5cm) via 3 multi-directional wind-sheared mipmapped rippleDetailTex.ba layers
 * Uses Reoriented Normal Mapping (blendRNM_YUp) + distance/fwidth filtering + Toksvig variance conservation.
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
  float windNorm = clamp(windSpeed / 13.0, 0.26, 1.95);
  float aniso = 1.18 + 0.55 * clamp(windSpeed / 16.0, 0.0, 1.0);

  // Screen-space footprint derivative in meters/pixel to guarantee zero sub-pixel aliasing
  vec2 dxz = max(fwidth(worldXZ), vec2(0.0005));
  float pixelFootprint = max(dxz.x, dxz.y);

  // --- LEVEL 3: Short Gravity-Capillary Surface Ripples (5cm - 100cm) ---
  vec2 slopeL3 = vec2(0.0);
  float filteredVar = 0.0;
  float ampL3 = (0.14 + 0.22 * windNorm) * (0.78 + surfaceRoughness * 1.15);

  // 4 non-grid gradient-noise wavelet octaves (~2.2m, 0.95m, 0.42m, 0.18m)
  const float freqs3[4] = float[4](0.45, 1.05, 2.35, 5.20);
  const float speeds3[4] = float[4](1.25, 1.85, 2.65, 3.70);
  const float weights3[4] = float[4](0.42, 0.34, 0.26, 0.19);
  const float angles3[4] = float[4](0.18, -0.42, 0.68, -0.94);

  for (int i = 0; i < 4; i++) {
    float f = freqs3[i];
    float ca = cos(angles3[i]);
    float sa = sin(angles3[i]);
    vec2 dDir = normalize(windDir * ca + windPerp * sa);
    vec2 dPerp = vec2(-dDir.y, dDir.x);

    vec2 lp = vec2(
      dot(worldXZ, dDir) * f - time * speeds3[i] * (0.58 + 0.32 * windNorm),
      dot(worldXZ, dPerp) * f / aniso
    );

    float nyquist = 1.0 / (1.0 + pow(max(camDist * f * 0.018, pixelFootprint * f * 1.8), 1.75));
    float w = weights3[i] * ampL3;
    filteredVar += (1.0 - nyquist) * w * w * 1.15;

    if (nyquist > 0.012) {
      vec3 gd = gradNoise2DDeriv(lp + vec2(float(i) * 17.3, float(i) * 9.1));
      // Sharpen troughs/crests slightly using value-modulated derivative
      float sharp = 1.0 + 0.32 * gd.x;
      vec2 gradW = dDir * (gd.y * f * sharp) + dPerp * (gd.z * f / aniso);
      slopeL3 += gradW * (w * nyquist * 0.42);
    }
  }

  // Two crossed mipmapped periodic wave-packet layers from rippleDetailTex.rg (tiles 3.4m & 1.35m -> 5-40cm ripples!)
  float fadeTex3A = 1.0 - smoothstep(45.0, 210.0, camDist);
  float fadeTex3B = 1.0 - smoothstep(22.0, 95.0, camDist);
  if (fadeTex3A > 0.01) {
    vec2 uv3A = (mat2(windDir.x, -windDir.y, windDir.y, windDir.x) * worldXZ) / 3.4
      - vec2(0.0, time * (0.24 + 0.10 * windNorm));
    vec2 s3A = texture2D(rippleDetailTex, uv3A).rg * 2.0 - 1.0;
    vec2 wS3A = windPerp * s3A.x + windDir * s3A.y;
    slopeL3 += wS3A * (0.16 * ampL3 * fadeTex3A);
    filteredVar += (1.0 - fadeTex3A) * (0.018 * ampL3 * ampL3);
  }
  if (fadeTex3B > 0.01) {
    mat2 rotB = mat2(0.82, -0.57, 0.57, 0.82);
    vec2 uv3B = (rotB * worldXZ) / 1.35 - windDir * (time * (0.42 + 0.16 * windNorm));
    vec2 s3B = texture2D(rippleDetailTex, uv3B).rg * 2.0 - 1.0;
    vec2 wS3B = transpose(rotB) * s3B;
    slopeL3 += wS3B * (0.14 * ampL3 * fadeTex3B);
    filteredVar += (1.0 - fadeTex3B) * (0.016 * ampL3 * ampL3);
  }

  vec3 nLevel3 = normalize(vec3(-slopeL3.x, 1.0, -slopeL3.y));

  // --- LEVEL 4: Millimeter-to-Centimeter Wind Capillary Waves (mm - 5cm) ---
  // Sampled from mipmapped rippleDetailTex.ba across 3 wind-fanned scales (0.62m, 0.27m, 0.12m tiles!)
  vec2 slopeL4 = vec2(0.0);
  float ampL4 = (0.11 + 0.19 * clamp(windSpeed / 11.0, 0.18, 1.6));

  float fade4A = 1.0 - smoothstep(16.0, 62.0, camDist);
  float fade4B = 1.0 - smoothstep(8.0, 32.0, camDist);
  float fade4C = 1.0 - smoothstep(3.5, 15.0, camDist);

  if (fade4A > 0.01) {
    mat2 r4A = mat2(0.96, -0.28, 0.28, 0.96);
    vec2 uv4A = (r4A * worldXZ) / 0.62 - windDir * (time * (0.58 + 0.22 * windNorm));
    vec2 s4A = texture2D(rippleDetailTex, uv4A).ba * 2.0 - 1.0;
    slopeL4 += (transpose(r4A) * s4A) * (0.16 * ampL4 * fade4A);
  }
  if (fade4B > 0.01) {
    mat2 r4B = mat2(0.91, 0.41, -0.41, 0.91);
    vec2 uv4B = (r4B * worldXZ) / 0.27 - windDir * (time * (0.92 + 0.34 * windNorm));
    vec2 s4B = texture2D(rippleDetailTex, uv4B).ba * 2.0 - 1.0;
    slopeL4 += (transpose(r4B) * s4B) * (0.135 * ampL4 * fade4B);
  }
  if (fade4C > 0.01) {
    mat2 r4C = mat2(0.79, -0.61, 0.61, 0.79);
    vec2 uv4C = (r4C * worldXZ) / 0.125 - windDir * (time * (1.35 + 0.45 * windNorm));
    vec2 s4C = texture2D(rippleDetailTex, uv4C).ba * 2.0 - 1.0;
    slopeL4 += (transpose(r4C) * s4C) * (0.11 * ampL4 * fade4C);
  }

  // Conserve capillary energy into microfacet roughness as distance filters out mm-scale ripples
  filteredVar += (1.0 - fade4A * 0.5 - fade4B * 0.35 - fade4C * 0.15) * (0.022 * ampL4 * ampL4);

  vec3 nLevel4 = normalize(vec3(-slopeL4.x, 1.0, -slopeL4.y));

  // Reoriented Normal Mapping (RNM) preserves full steepness of macro + Level 3 + Level 4 normals!
  vec3 n123 = blendRNM_YUp(macroN, nLevel3);
  vec3 n1234 = blendRNM_YUp(n123, nLevel4);

  res.normal = n1234;
  res.rippleNormal = n123;
  res.capillarySlope = slopeL4 + slopeL3 * 0.45;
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
