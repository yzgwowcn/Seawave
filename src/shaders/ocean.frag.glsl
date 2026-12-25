// Photorealism V2 — Physically-Based Ocean Fragment Shader (Linear HDR calibrated)
// Features:
// - 4-Level RNM Water Micro-Surface Normals + Toksvig Roughness Conservation
// - Discrete Multi-Scale Sparkling Sun Glitter (zero blurry white ribbon)
// - Non-Regular Wave-Refracted Optical Ray-Convergence Underwater Caustics
// - 4-Tier Porous Foam with Independent 3D Bubble Normals, Roughness, Subsurface Scattering & Persistent History
// - 10 Diagnostic Shader Debug Views

uniform float uTime;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform float uSunIntensity;
uniform float uSkyTurbidity;
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform float uCloudSpeed;
uniform float uFogDensity;
uniform float uVisibility;
uniform float uWindSpeed;
uniform vec2 uWindDir;
uniform float uWaveHeight;
uniform float uSurfaceRoughness;
uniform float uFoamCoverage;
uniform float uRainIntensity;
uniform vec3 uWaterAbsorption;
uniform vec3 uWaterScattering;
uniform float uWaterTurbidity;
uniform vec3 uColorTempTint;
uniform float uLightningFlash;
uniform vec3 uLightningDir;
uniform sampler2D uRippleDetailTex;
uniform int uDebugView;

varying vec3 vWorldPos;
varying vec3 vMacroNormal;
varying float vJacobian;
varying float vCurvature;
varying float vCrestHeight;
varying float vRestDepth;
varying float vCamDist;

// Evaluate matching wind-advected cloud deck reflection on the ocean surface
float sampleReflectedCloud(vec3 reflDir) {
  if (uCloudCoverage < 0.03 || reflDir.y <= 0.015) return 0.0;
  float alt = 1450.0;
  vec2 cloudUV = reflDir.xz * (alt / max(reflDir.y, 0.075)) * 0.00018;
  cloudUV -= uWindDir * (uTime * uCloudSpeed * 0.014);
  float n1 = fbm2D(cloudUV * 1.85);
  float n2 = fbm2D(cloudUV * 4.4 + vec2(n1 * 1.1));
  float raw = n1 * 0.65 + n2 * 0.35;
  float threshold = mix(0.68, 0.20, uCloudCoverage);
  float cov = smoothstep(threshold, threshold + 0.24, raw);
  float horizonFade = smoothstep(0.015, 0.20, reflDir.y);
  return cov * clamp(uCloudDensity, 0.0, 1.4) * horizonFade;
}

/**
 * Photorealism V2 — Non-Regular Optical Wave-Refracted Ray-Convergence Caustics.
 * Replaces Voronoi polygonal cells with true optical ray-convergence interference of
 * crossed dispersive surface wavelets + nonlinear wave-normal refraction + broken focal envelopes!
 */
float computeOpticalCaustics(
  vec2 seabedXZ,
  vec3 surfaceNormal,
  float waterDepth,
  float time,
  vec3 sunDir,
  vec2 windDir
) {
  // Project sun ray onto seabed refracted by actual water surface normal!
  vec2 sunOffset = sunDir.xz / max(sunDir.y, 0.20);
  vec2 refrP = seabedXZ - sunOffset * (waterDepth * 0.55) + surfaceNormal.xz * (0.35 + waterDepth * 0.65);

  // Large-scale optical focus/defocus envelope creates natural dark gaps & broken caustic patches
  float macroEnv = fbm2D(refrP * 0.38 - windDir * (time * 0.08));
  float focusPatch = smoothstep(0.26, 0.72, macroEnv);
  if (focusPatch < 0.01) return 0.0;

  // Nonlinear swirling wave-lens UV distortion breaks all grid/line periodicity
  vec2 lensWarp1 = vec2(
    gradNoise2DDeriv(refrP * 0.75 + vec2(time * 0.19, -time * 0.14)).x,
    gradNoise2DDeriv(FBM_ROT * refrP * 0.82 + vec2(-time * 0.16, time * 0.21)).x
  ) * 0.62;

  vec2 p = refrP + lensWarp1;

  // Accumulate optical ray convergence (divergence of refracted surface wave gradients)
  // across 5 incommensurate dispersive wave-trains -> curved intersecting light filaments & bright focal knots!
  const vec2 dirs[5] = vec2[5](
    vec2(0.86, 0.51),
    vec2(-0.62, 0.78),
    vec2(0.31, -0.95),
    vec2(-0.93, -0.37),
    vec2(0.71, -0.70)
  );
  const float freqs[5] = float[5](2.15, 3.38, 4.92, 6.85, 9.40);
  const float spds[5]  = float[5](0.92, 1.24, 1.58, 1.95, 2.38);
  const float amps[5]  = float[5](0.34, 0.28, 0.22, 0.16, 0.11);

  float convergenceA = 0.0;
  float convergenceB = 0.0;
  vec2 rayDisp = vec2(0.0);

  for (int i = 0; i < 5; i++) {
    float ph = dot(p, dirs[i]) * freqs[i] - time * spds[i] + float(i) * 1.93;
    // Slight secondary ray offset simulates wave-crest focal thickness variation
    rayDisp += dirs[i] * (cos(ph) * amps[i] * 0.28);
    convergenceA += sin(ph + sin(ph * 0.65) * 0.45) * amps[i];
  }

  // Second pass evaluated at refracted ray-displaced coordinate -> sharp non-polygonal caustic cusps!
  vec2 pFocused = p + rayDisp * (0.65 + 0.35 * waterDepth);
  for (int i = 0; i < 5; i++) {
    float ph2 = dot(pFocused, dirs[i]) * (freqs[i] * 1.17) - time * (spds[i] * 1.08) + float(i) * 2.71;
    convergenceB += cos(ph2) * amps[i];
  }

  // Construct variable-width focal filaments + bright intersection nodes (zero closed polygons!)
  float filamentA = pow(clamp(0.54 + convergenceA * 0.68, 0.0, 1.0), 4.5);
  float filamentB = pow(clamp(0.52 + convergenceB * 0.72, 0.0, 1.0), 5.2);
  float ridgeFine = ridgedFbm2D(pFocused * 1.65 + vec2(time * 0.22, -time * 0.18));

  // Combine intersecting light sheets & punch discontinuous dark breaks
  float rawCaustic = (filamentA * 0.65 + filamentB * 0.85) * (0.45 + 0.95 * pow(ridgeFine, 2.2));
  float breakup = smoothstep(0.30, 0.76, fbm2D(pFocused * 1.15 + vec2(-time * 0.15, time * 0.12)));

  return clamp(rawCaustic * focusPatch * breakup * 1.65, 0.0, 1.6);
}

// Color ramp helper for scalar debug visualizations
vec3 debugHeatRamp(float x) {
  float t = clamp(x, 0.0, 1.0);
  vec3 c0 = vec3(0.03, 0.06, 0.18);
  vec3 c1 = vec3(0.05, 0.48, 0.68);
  vec3 c2 = vec3(0.22, 0.82, 0.42);
  vec3 c3 = vec3(0.98, 0.84, 0.16);
  vec3 c4 = vec3(0.96, 0.18, 0.12);
  if (t < 0.25) return mix(c0, c1, t * 4.0);
  if (t < 0.50) return mix(c1, c2, (t - 0.25) * 4.0);
  if (t < 0.75) return mix(c2, c3, (t - 0.50) * 4.0);
  return mix(c3, c4, (t - 0.75) * 4.0);
}

void main() {
  vec2 worldXZ = vWorldPos.xz;
  float seabedY = getSeabedHeight(worldXZ);
  float shoreDist = getShorelineDistance(worldXZ);
  float actualDepth = vWorldPos.y - seabedY;

  if (actualDepth <= -0.02) {
    discard;
  }
  float shoreAlpha = smoothstep(-0.018, 0.055, actualDepth);
  float waterDepth = max(0.005, actualDepth);

  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 macroN = normalize(vMacroNormal);

  // 1. 4-Level RNM Water Micro-Surface Normals + Rain Impact Ripples
  MicroSurfaceResult micro = evaluateMicroSurfaceDetail(
    macroN,
    worldXZ,
    uTime,
    vCamDist,
    uWindSpeed,
    uWindDir,
    uSurfaceRoughness,
    uRippleDetailTex
  );
  vec4 rainRip = evaluateRainRipples(worldXZ, uTime, vCamDist, uRainIntensity);

  vec3 N = micro.normal;
  if (uRainIntensity > 0.01) {
    vec3 rainN = normalize(vec3(-rainRip.x, 1.0, -rainRip.y));
    N = blendRNM_YUp(N, rainN);
  }
  if (dot(N, V) < 0.025) {
    N = normalize(N + V * (0.03 - dot(N, V)));
  }

  // 2. Evaluate 4-Tier Multi-Scale Porous Foam & Persistent History
  FoamEvaluation foam = evaluateOceanFoamV2(
    worldXZ,
    N,
    macroN,
    uTime,
    vCamDist,
    vJacobian,
    vCurvature,
    vCrestHeight,
    waterDepth,
    shoreDist,
    uWindSpeed,
    uWindDir,
    uFoamCoverage,
    uWaveHeight
  );

  // Toksvig effective water roughness
  float waterRoughness = clamp(
    uSurfaceRoughness +
    micro.filteredVar * 0.55 +
    rainRip.z +
    clamp(uWindSpeed / 30.0, 0.0, 1.0) * 0.038,
    0.014,
    0.45
  );
  float effectiveRoughness = mix(waterRoughness, foam.foamRoughness, foam.finalAlpha);

  // =========================================================================
  // DIAGNOSTIC SHADER DEBUG VIEWS (1..10)
  // =========================================================================
  if (uDebugView > 0) {
    vec3 dbg = vec3(0.0);
    if (uDebugView == 1) {
      // Foam Generation Mask
      dbg = debugHeatRamp(foam.genMask);
    } else if (uDebugView == 2) {
      // Foam Density
      dbg = debugHeatRamp(clamp(foam.density, 0.0, 1.0));
    } else if (uDebugView == 3) {
      // Foam Porosity (internal cutouts & bubble holes)
      dbg = vec3(foam.porosityOut, foam.finalAlpha * 0.65, foam.porosityOut * 0.35);
    } else if (uDebugView == 4) {
      // Foam History (R = active breaking, G = shore/rock surf, B = residual trails)
      dbg = clamp(foam.historyRGB, 0.0, 1.0);
    } else if (uDebugView == 5) {
      // Wave Jacobian (bright red/yellow where J < 1 compresses & breaks; blue where J > 1 stretches)
      float comp = clamp(1.0 - vJacobian, -0.5, 1.0);
      dbg = debugHeatRamp(clamp(comp * 0.8 + 0.25, 0.0, 1.0));
    } else if (uDebugView == 6) {
      // Wave Curvature
      dbg = debugHeatRamp(clamp(vCurvature * 0.65 + 0.35, 0.0, 1.0));
    } else if (uDebugView == 7) {
      // Surface Normal (4-level RNM + Foam Bubble Normal)
      vec3 visN = normalize(mix(N, foam.foamNormal, foam.finalAlpha));
      dbg = visN * 0.5 + 0.5;
    } else if (uDebugView == 8) {
      // Surface Roughness
      dbg = vec3(effectiveRoughness);
    } else if (uDebugView == 9) {
      // Water Depth (0..15m mapped across heat ramp)
      dbg = debugHeatRamp(1.0 - exp(-waterDepth * 0.22));
    } else if (uDebugView == 10) {
      // Shoreline Distance (contour bands every 2m)
      float dNorm = clamp(shoreDist / 40.0, 0.0, 1.0);
      float contour = smoothstep(0.06, 0.0, abs(fract(shoreDist * 0.5) - 0.5));
      dbg = mix(debugHeatRamp(dNorm), vec3(1.0), contour * 0.55);
    }
    // Output linear-compensated debug colors cleanly through ACES pipeline
    gl_FragColor = vec4(pow(clamp(dbg, 0.0, 1.0), vec3(2.0)) * 0.85, 1.0);
    return;
  }

  float NdotV = clamp(dot(N, V), 0.001, 1.0);
  float NdotL = max(dot(N, uSunDir), 0.0);

  // 3. Cloud Shadow Occlusion & Solar Radiance
  vec2 shadowUV = worldXZ * 0.00052 - uWindDir * (uTime * uCloudSpeed * 0.015);
  float cloudPatch = smoothstep(
    mix(0.70, 0.18, uCloudCoverage),
    mix(0.92, 0.56, uCloudCoverage),
    fbm2D(shadowUV * 2.2)
  );
  float globalCloudOcc = smoothstep(0.36, 0.96, uCloudCoverage) * clamp(uCloudDensity * 0.85, 0.0, 1.0);
  float sunVisibility = clamp(1.0 - max(globalCloudOcc * 0.92, cloudPatch * uCloudDensity * 0.52), 0.04, 1.0);

  vec3 sunColor = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * sunVisibility * uColorTempTint;

  // 4. Dynamic Sky + Cloud Environment Reflection
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.012);
  R = normalize(R);

  vec3 skyRefl = computeSkyRadiance(
    R,
    uSunDir,
    uSkyTurbidity,
    uCloudCoverage,
    uCloudDensity,
    uSunIntensity,
    uFogDensity,
    uColorTempTint,
    uLightningFlash,
    uLightningDir
  );

  float reflCloud = sampleReflectedCloud(R);
  if (reflCloud > 0.005) {
    float sunAlign = max(0.0, dot(R, uSunDir));
    float sunsetWarm = smoothstep(0.26, 0.015, uSunDir.y);
    vec3 cloudLit = mix(vec3(0.55, 0.62, 0.72), vec3(1.15, 0.46, 0.14), sunsetWarm) *
      (0.38 + 0.62 * sunVisibility) * uColorTempTint;
    vec3 cloudDark = mix(vec3(0.11, 0.15, 0.20), vec3(0.032, 0.042, 0.058), smoothstep(0.8, 1.45, uCloudDensity)) * uColorTempTint;
    vec3 cloudCol = mix(cloudDark, cloudLit, clamp(0.35 + pow(sunAlign, 4.0) * 0.65, 0.0, 1.0));
    cloudCol += vec3(0.55, 0.72, 1.0) * uLightningFlash * 0.85;
    skyRefl = mix(skyRefl, cloudCol, clamp(reflCloud * 0.72, 0.0, 0.88));
  }

  vec3 skyZenith = computeSkyRadiance(
    vec3(0.0, 0.88, -0.47),
    uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
    uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
  );
  vec3 skyHorizon = computeSkyRadiance(
    vec3(0.0, 0.24, -0.97),
    uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
    uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
  );
  vec3 skyAmbient = mix(skyHorizon, skyZenith, 0.52);

  // 5. Beer-Lambert Water Volume Optics, Shallow Refraction & Non-Regular Optical Caustics
  vec3 refrDir = refract(-V, N, 0.75);
  float refrVertical = max(0.24, -refrDir.y);
  float opticalPath = waterDepth / refrVertical;
  vec3 transmittance = exp(-uWaterAbsorption * opticalPath);

  vec3 seabedColor = vec3(0.0);
  if (waterDepth < 9.5) {
    vec2 refrXZ = worldXZ + refrDir.xz * min(waterDepth * 0.72, 1.7);
    float sandGrain = fbm2D(refrXZ * 1.8);
    float pebbleVar = valueNoise2D(refrXZ * 9.5);
    vec3 sandAlbedo = mix(vec3(0.095, 0.088, 0.072), vec3(0.162, 0.145, 0.114), sandGrain * 0.68 + pebbleVar * 0.32);
    float rBase = getRockBaseShadow(refrXZ);
    sandAlbedo = mix(sandAlbedo, vec3(0.032, 0.034, 0.036), rBase * 0.75);

    // Significantly attenuate caustics under Overcast, Rainy, and Storm clouds
    float causticVis = pow(sunVisibility, 2.4) *
      clamp(1.0 - uWaterTurbidity * 1.35, 0.05, 1.0) *
      smoothstep(0.02, 0.16, uSunDir.y) *
      (1.0 - uRainIntensity * 0.85);

    float caustics = 0.0;
    if (causticVis > 0.01) {
      caustics = computeOpticalCaustics(refrXZ, N, waterDepth, uTime, uSunDir, uWindDir);
    }
    float causticDepthFade = exp(-waterDepth * 0.78) * smoothstep(0.04, 0.24, waterDepth);

    vec3 seabedLight = skyAmbient * 0.50 + sunColor * (0.36 + caustics * 1.15 * causticDepthFade * causticVis);
    seabedColor = sandAlbedo * seabedLight;
  }

  // Deep ocean volume in-scattering: heavy, layered pelagic marine depth
  float waveSlopeLight = 0.46 + 0.54 * clamp(dot(macroN, uSunDir) * 0.6 + 0.4, 0.0, 1.0);
  vec3 deepScatter = uWaterScattering * (skyAmbient * 0.68 + sunColor * (0.20 + 0.22 * NdotL)) * waveSlopeLight;
  float depthWeight = mix(1.06, 0.46, smoothstep(1.8, 22.0, waterDepth));
  deepScatter *= depthWeight;

  // Translucent Wave Crest Subsurface Scattering
  float crestFactor = smoothstep(0.06, 0.58, vCrestHeight / max(0.32, uWaveHeight));
  vec3 backLightDir = normalize(uSunDir + N * 0.48);
  float backScatter = pow(clamp(dot(V, -backLightDir), 0.0, 1.0), 3.2);
  float frontLift = pow(1.0 - NdotV, 2.4) * max(0.0, dot(macroN, uSunDir)) * 0.42;
  float sssDistFade = 1.0 - smoothstep(45.0, 220.0, vCamDist) * 0.74;
  float sssMask = crestFactor * (backScatter * 1.65 + frontLift) * smoothstep(0.6, 3.2, waterDepth) * sssDistFade;

  float sunsetWarm = smoothstep(0.24, 0.015, uSunDir.y);
  vec3 sssTint = mix(
    vec3(0.014, 0.34, 0.30),
    vec3(0.46, 0.18, 0.035),
    sunsetWarm * 0.72
  );
  vec3 crestSSS = sssTint * sunColor * sssMask * (0.82 + 0.42 * (1.0 - uWaterTurbidity));

  vec3 waterBody = seabedColor * transmittance + deepScatter * (1.0 - transmittance) + crestSSS;

  // 6. Physically-Based Schlick Fresnel Water Reflection
  float fresnel = fresnelWater(NdotV);
  float effFresnel = clamp(mix(fresnel, fresnel * 0.85 + 0.022, waterRoughness * 1.15), 0.02, 0.94);
  effFresnel *= smoothstep(0.0, 0.16, waterDepth) * 0.78 + 0.22;

  vec3 cleanWaterColor = mix(waterBody, skyRefl, effFresnel);

  // 7. Brilliant Discrete Multi-Scale Sparkling Sun Glitter (crisp independent diamonds with blue water between glints!)
  float directSunBreak = smoothstep(0.16, 0.52, sunVisibility) * clamp(uSunIntensity / 0.6, 0.0, 1.0);
  vec3 waterSpecular = vec3(0.0);

  if (uSunDir.y > -0.02 && directSunBreak > 0.005) {
    vec3 H = normalize(uSunDir + V);
    float F_sun = fresnelWater(max(dot(H, V), 0.0));
    float sunAbove = smoothstep(-0.02, 0.032, uSunDir.y);

    // A) Crisp microfacet GGX on the 4-level RNM normal (creates natural wavelet catchlights without a blurry ribbon)
    float NdotH = max(dot(N, H), 0.0);
    float roughWavelet = clamp(0.022 + waterRoughness * 0.36, 0.022, 0.17);
    float D_base = distributionGGX(NdotH, roughWavelet);
    float G_base = geometrySmith(NdotV, max(NdotL, 0.01), roughWavelet);
    float specWavelet = min((D_base * G_base * F_sun) / max(4.0 * NdotV * max(NdotL, 0.06), 0.05), 4.5);

    // B) Multi-Scale Discrete Sparkling Micro-Facets:
    // Near camera -> larger dispersed wavelet flashes; Mid/Far -> dense fine pinpoint sparkles!
    vec2 driftG = uWindDir * (uTime * (0.95 + uWindSpeed * 0.14));
    vec3 cellNear = voronoiF1F2(worldXZ * 6.2 - driftG, 0.94);
    vec3 cellMid  = voronoiF1F2(FBM_ROT * worldXZ * 15.5 + driftG * 1.25, 0.96);
    vec3 cellFar  = voronoiF1F2(FBM_ROT2 * worldXZ * 34.0 - driftG * 1.55, 0.96);

    float phNear = cellNear.z * 6.28318 + uTime * (2.8 + uWindSpeed * 0.24);
    float phMid  = cellMid.z  * 6.28318 - uTime * (3.9 + uWindSpeed * 0.30);
    float phFar  = cellFar.z  * 6.28318 + uTime * (4.7 + uWindSpeed * 0.34);

    float tiltAmp = 0.095 + 0.055 * clamp(uWindSpeed / 14.0, 0.0, 1.2);
    vec2 tNear = vec2(cos(phNear), sin(phNear)) * tiltAmp;
    vec2 tMid  = vec2(sin(phMid),  cos(phMid))  * (tiltAmp * 1.18);
    vec2 tFar  = vec2(cos(phFar), -sin(phFar))  * (tiltAmp * 1.25);

    float wNear = 1.0 - smoothstep(10.0, 52.0, vCamDist);
    float wMid  = (1.0 - smoothstep(45.0, 210.0, vCamDist));
    float wFar  = smoothstep(16.0, 75.0, vCamDist) * (1.0 - smoothstep(260.0, 1100.0, vCamDist));

    // Tight cell-core gating guarantees clear blue seawater spaces between individual sparkles!
    float maskNear = smoothstep(0.46, 0.12, cellNear.x) * wNear;
    float maskMid  = smoothstep(0.48, 0.14, cellMid.x)  * wMid;
    float maskFar  = smoothstep(0.50, 0.16, cellFar.x)  * wFar;

    vec3 nNear = normalize(N + vec3(tNear.x + micro.capillarySlope.x * 0.45, 0.0, tNear.y + micro.capillarySlope.y * 0.45));
    vec3 nMid  = normalize(N + vec3(tMid.x  + micro.capillarySlope.x * 0.65, 0.0, tMid.y  + micro.capillarySlope.y * 0.65));
    vec3 nFar  = normalize(micro.rippleNormal + vec3(tFar.x, 0.0, tFar.y));

    float dNear = distributionGGX(max(dot(nNear, H), 0.0), 0.016);
    float dMid  = distributionGGX(max(dot(nMid,  H), 0.0), 0.013);
    float dFar  = distributionGGX(max(dot(nFar,  H), 0.0), 0.015 + 0.012 * smoothstep(60.0, 450.0, vCamDist));

    // Occasional brilliant diamond star-glints (~14% of aligned facets)
    float diamondBoost = 1.0 + 3.2 * step(0.86, fract(cellMid.z * 17.3 + cellNear.z * 9.1));

    float sparkleSum =
      min(dNear * maskNear * 0.15, 16.0) +
      min(dMid  * maskMid  * 0.13 * diamondBoost, 24.0) +
      min(dFar  * maskFar  * 0.11, 12.0);

    waterSpecular = sunColor * (specWavelet * 0.16 + sparkleSum * (0.28 + 0.72 * F_sun)) * sunAbove * directSunBreak;
    waterSpecular *= (1.0 - uRainIntensity * 0.78);
  }

  // Subtle raindrop surface-impact specular glint
  if (rainRip.w > 0.01) {
    vec3 impactLight = skyAmbient * 1.65 + sunColor * 0.45 + vec3(0.65, 0.80, 1.0) * uLightningFlash * 1.6;
    waterSpecular += impactLight * rainRip.w * 0.24;
  }

  // Storm Lightning Specular Reflection across turbulent waves
  if (uLightningFlash > 0.001) {
    vec3 Ldir = normalize(uLightningDir);
    vec3 H_l = normalize(Ldir + V);
    float lNdotH = max(dot(N, H_l), 0.0);
    float D_l = distributionGGX(lNdotH, clamp(waterRoughness * 1.15 + 0.06, 0.06, 0.38));
    float lSpec = min(D_l * fresnelWater(NdotV) * 0.28, 5.5);
    waterSpecular += vec3(0.62, 0.76, 1.0) * uLightningFlash * (lSpec + 0.12 * effFresnel);
  }

  vec3 oceanColor = cleanWaterColor + waterSpecular;

  // =========================================================================
  // 8. PHYSICALLY-BASED MULTI-DENSITY FOAM LIGHTING & MATERIAL (P0)
  // =========================================================================
  if (foam.finalAlpha > 0.003) {
    vec3 fN = foam.foamNormal;
    float dens = clamp(foam.density, 0.0, 1.35);
    float densNorm = clamp(dens / 1.10, 0.0, 1.0);

    // Reference Linear Albedos (#F2F5F3 sunlit, #D2E3E7 ambient sky, #94B6C3 shadow):
    vec3 refSunAlbedo    = vec3(0.88, 0.91, 0.895);
    vec3 refAmbAlbedo    = vec3(0.64, 0.765, 0.80);
    vec3 refShadowAlbedo = vec3(0.29, 0.46, 0.54);

    vec3 densityTint = mix(refShadowAlbedo, refSunAlbedo, smoothstep(0.06, 0.92, densNorm));

    float fNdotL = dot(fN, uSunDir);
    float directLit = clamp(fNdotL * 0.55 + 0.45, 0.0, 1.0);
    float shadowSide = clamp(-fNdotL * 0.5 + 0.5, 0.0, 1.0);
    float bubbleAO = mix(0.66, 1.0, smoothstep(0.12, 0.86, densNorm));

    // Multiple-scattering hemispherical sky irradiance on aerated whitecaps:
    // Aerated bubble clusters scatter ~75-85% of total hemispherical overcast sky flux (whereas dark storm water reflects only 2-5% at steep angles),
    // giving real storm whitecaps crisp, dramatic bright silver-white contrast against dark storm troughs!
    float stormHemiBoost = mix(1.26, 3.85, smoothstep(0.62, 0.99, uCloudCoverage));
    vec3 hemiIrradiance = (skyZenith * 0.62 + skyHorizon * 0.52) * stormHemiBoost;

    vec3 diffuseSky = refAmbAlbedo * hemiIrradiance * (0.58 + 0.42 * fN.y) * bubbleAO;
    vec3 diffuseSun = refSunAlbedo * sunColor * pow(directLit, 1.25) * 0.48;
    vec3 coolShadow = mix(waterBody * 1.35, refShadowAlbedo * hemiIrradiance, 0.65) * shadowSide * 0.32;

    vec3 H_f = normalize(uSunDir + V);
    float fSpec = distributionGGX(max(dot(fN, H_f), 0.0), foam.foamRoughness) * 0.055;
    vec3 bubbleRim = sunColor * (fSpec + foam.bubbleSparkle * 0.10) * directSunBreak;

    vec3 lightningFoam = vec3(0.72, 0.84, 1.0) * uLightningFlash * (0.75 + 0.35 * fN.y);

    vec3 rawFoamLit = (diffuseSky + diffuseSun + coolShadow + bubbleRim + lightningFoam) * (uFoamBrightness * densityTint / 0.82);

    // Soft shoulder highlight compression preserves fine 3D bubble crevices even in bright sunlight
    vec3 compressedFoam = rawFoamLit / (1.0 + max(vec3(0.0), rawFoamLit - vec3(0.68)) * 0.46);

    // Foam suppresses mirror water specular
    vec3 underFoamWater = mix(oceanColor, cleanWaterColor * 0.92, clamp(foam.finalAlpha * 1.25, 0.0, 1.0));
    oceanColor = mix(underFoamWater, compressedFoam, foam.finalAlpha);
  }

  // 9. Seamless Aerial Perspective & Marine Haze
  vec3 viewRay = normalize(vWorldPos - uCameraPos);
  oceanColor = applyAtmosphereFog(
    oceanColor,
    vCamDist,
    vWorldPos.y,
    viewRay,
    uSunDir,
    uVisibility,
    uFogDensity,
    uRainIntensity,
    uSkyTurbidity,
    uCloudCoverage,
    uCloudDensity,
    uSunIntensity,
    uColorTempTint,
    uLightningFlash,
    uLightningDir
  );

  gl_FragColor = vec4(oceanColor, shoreAlpha);
}
