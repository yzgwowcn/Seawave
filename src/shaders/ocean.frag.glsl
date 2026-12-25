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
uniform float uWaveShadowStrength;
uniform float uCrestTransmission;
uniform float uBubbleScattering;
uniform float uBubbleDepth;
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

  // Toksvig + Spatial Wind Variation effective water roughness:
  // Calm slick zones (localWind ~ 0.3) stay glossy & bright sky-reflective; gust patches (localWind ~ 1.5) become darker & finely ruffled!
  float windRoughMod = mix(0.42, 1.38, clamp((micro.localWind - 0.25) / 1.30, 0.0, 1.0));
  float waterRoughness = clamp(
    uSurfaceRoughness * windRoughMod +
    micro.filteredVar * 0.68 +
    rainRip.z +
    clamp(uWindSpeed / 30.0, 0.0, 1.0) * 0.034 * windRoughMod,
    0.011,
    0.48
  );
  float effectiveRoughness = mix(waterRoughness, foam.foamRoughness, foam.finalAlpha);

  // =========================================================================
  // DIAGNOSTIC SHADER DEBUG MODES (Phase A: 01..15 + Foam/Bubble/Wind Views)
  // Early-exit geometry/normal/roughness/UV views before expensive lighting
  // =========================================================================
  if (uDebugView == 1) {
    // 02. Wave Height Field
    float hNorm = clamp(vCrestHeight / max(0.35, uWaveHeight * 0.9) * 0.5 + 0.5, 0.0, 1.0);
    gl_FragColor = vec4(pow(debugHeatRamp(hNorm), vec3(2.0)) * 0.85, 1.0);
    return;
  } else if (uDebugView == 2) {
    // 03. Macro Wave Normal (amplified XZ contrast so grid/ridges are unmistakably visible)
    vec3 vis = vec3(macroN.x * 2.2, macroN.z * 2.2, macroN.y) * 0.5 + 0.5;
    gl_FragColor = vec4(pow(clamp(vis, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 3) {
    // 04. Micro Normal (combined micro layers only, amplified XZ contrast)
    vec3 mn = micro.microOnlyNormal;
    vec3 vis = vec3(mn.x * 3.2, mn.z * 3.2, mn.y) * 0.5 + 0.5;
    gl_FragColor = vec4(pow(clamp(vis, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 4) {
    // 05. Individual Normal Layer A (Level 3 Surface Ripples)
    vec3 ln = micro.layerANormal;
    vec3 vis = vec3(ln.x * 3.6, ln.z * 3.6, ln.y) * 0.5 + 0.5;
    gl_FragColor = vec4(pow(clamp(vis, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 5) {
    // 06. Individual Normal Layer B (Level 4 Micro Wind Ripples)
    vec3 ln = micro.layerBNormal;
    vec3 vis = vec3(ln.x * 4.0, ln.z * 4.0, ln.y) * 0.5 + 0.5;
    gl_FragColor = vec4(pow(clamp(vis, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 6) {
    // 07. Individual Normal Layer C (Level 5 Capillary Waves)
    vec3 ln = micro.layerCNormal;
    vec3 vis = vec3(ln.x * 4.5, ln.z * 4.5, ln.y) * 0.5 + 0.5;
    gl_FragColor = vec4(pow(clamp(vis, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 7) {
    // 08. Surface Roughness
    gl_FragColor = vec4(vec3(pow(effectiveRoughness, 1.6)), 1.0);
    return;
  } else if (uDebugView == 12) {
    // 13. Foam Mask
    gl_FragColor = vec4(vec3(pow(clamp(foam.finalAlpha, 0.0, 1.0), 1.8)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 14) {
    // 15. UV / World Coordinate Visualization (1m & 10m checker grid)
    vec2 g1 = abs(fract(worldXZ) - 0.5);
    vec2 g10 = abs(fract(worldXZ * 0.1) - 0.5);
    float l1 = smoothstep(0.46, 0.49, max(g1.x, g1.y));
    float l10 = smoothstep(0.47, 0.495, max(g10.x, g10.y));
    vec3 uvCol = vec3(fract(worldXZ.x * 0.1), fract(worldXZ.y * 0.1), 0.18) * 0.5 + vec3(l1 * 0.25 + l10 * 0.65);
    gl_FragColor = vec4(pow(clamp(uvCol, 0.0, 1.0), vec3(2.0)) * 0.85, 1.0);
    return;
  } else if (uDebugView == 15) {
    // 16. Foam Density
    gl_FragColor = vec4(pow(debugHeatRamp(clamp(foam.density, 0.0, 1.0)), vec3(2.0)) * 0.88, 1.0);
    return;
  } else if (uDebugView == 16) {
    // 17. Foam Thickness
    gl_FragColor = vec4(pow(debugHeatRamp(clamp(foam.thickness * 0.72, 0.0, 1.0)), vec3(2.0)) * 0.88, 1.0);
    return;
  } else if (uDebugView == 17) {
    // 18. Subsurface Bubble Concentration (Layer B + Layer C)
    float bubVis = clamp(foam.subsurfaceBubbles * 0.72 + foam.deepBubbleCloud * 0.38, 0.0, 1.0);
    gl_FragColor = vec4(pow(debugHeatRamp(bubVis), vec3(2.0)) * 0.88, 1.0);
    return;
  } else if (uDebugView == 18) {
    // 19. Foam History (Ping-Pong RT RGB: R=Density, G=Freshness, B=Bubbles)
    gl_FragColor = vec4(pow(clamp(foam.historyRGB, 0.0, 1.0), vec3(2.0)) * 0.88, 1.0);
    return;
  } else if (uDebugView == 19) {
    // 20. Wave Jacobian & Curvature
    float comp = clamp(1.0 - vJacobian, -0.5, 1.0);
    gl_FragColor = vec4(pow(debugHeatRamp(clamp(comp * 0.8 + 0.25, 0.0, 1.0)), vec3(2.0)) * 0.88, 1.0);
    return;
  } else if (uDebugView == 20) {
    // 21. Spatial Wind Variation Field
    gl_FragColor = vec4(pow(debugHeatRamp(clamp(micro.localWind * 0.65, 0.0, 1.0)), vec3(2.0)) * 0.88, 1.0);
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
    if (causticVis > 0.01 && uDebugFlagsC.x > 0.5) {
      caustics = computeOpticalCaustics(refrXZ, N, waterDepth, uTime, uSunDir, uWindDir);
    }
    float causticDepthFade = exp(-waterDepth * 0.78) * smoothstep(0.04, 0.24, waterDepth);

    vec3 seabedLight = skyAmbient * 0.50 + sunColor * (0.36 + caustics * 1.15 * causticDepthFade * causticVis);
    seabedColor = sandAlbedo * seabedLight;
  }

  // Deep ocean volume in-scattering + Wave Self-Shadowing (Phase B4):
  // Troughs receive shadowed direct sun while retaining sky ambient + ocean depth color (NEVER flat black!)
  float waveShadow = computeWaveSelfShadow(
    worldXZ,
    vCrestHeight,
    macroN,
    uSunDir,
    uTime,
    uWaveShadowStrength * uDebugFlagsA.x
  );
  // Trough ambient occlusion deepens wave valleys subtly so crests & wave faces read with physical mass
  float troughAO = mix(0.68, 1.08, smoothstep(-0.35, 0.45, vCrestHeight / max(0.28, uWaveHeight * 0.72)));
  float waveSlopeLight = (0.42 + 0.58 * clamp(dot(macroN, uSunDir) * 0.65 + 0.35, 0.0, 1.0)) * troughAO;
  vec3 deepScatter = uWaterScattering * (skyAmbient * (0.72 * troughAO) + sunColor * (0.24 + 0.28 * NdotL) * waveShadow) * waveSlopeLight;
  float depthWeight = mix(1.08, 0.48, smoothstep(1.8, 22.0, waterDepth));
  deepScatter *= depthWeight;

  // Translucent Wave Crest Backlit Subsurface Transmission (Phase B4):
  // Occurs ONLY on elevated, thin, convex crests backlit by the sun -> glowing emerald-turquoise / sunset amber!
  float crestElev = smoothstep(0.08, 0.56, vCrestHeight / max(0.28, uWaveHeight * 0.76));
  float crestThinness = smoothstep(-0.02, 0.32, vCurvature + max(0.0, crestElev) * 0.22);
  vec3 backLightDir = normalize(uSunDir + macroN * 0.42);
  float backScatter = pow(clamp(dot(V, -backLightDir), 0.0, 1.0), 3.4);
  float grazeLift = pow(1.0 - NdotV, 2.2) * max(0.0, dot(macroN, uSunDir)) * 0.34;
  float sssDistFade = 1.0 - smoothstep(42.0, 210.0, vCamDist) * 0.72;
  float sssMask = crestElev * (0.45 + 0.55 * crestThinness) * (backScatter * 1.95 + grazeLift) *
    smoothstep(0.55, 2.8, waterDepth) * sssDistFade * uCrestTransmission * (0.55 + 0.45 * waveShadow);

  float sunsetWarm = smoothstep(0.24, 0.015, uSunDir.y);
  vec3 sssTint = mix(
    vec3(0.015, 0.38, 0.33),
    vec3(0.52, 0.20, 0.038),
    sunsetWarm * 0.76
  );
  vec3 crestSSS = sssTint * sunColor * sssMask * (0.85 + 0.40 * (1.0 - uWaterTurbidity));

  vec3 waterBody = (seabedColor * transmittance + deepScatter * (1.0 - transmittance) + crestSSS) * uDebugFlagsB.w;

  // =========================================================================
  // 5B. SUBSURFACE BUBBLE LAYER (Layer B) & DEEP BUBBLE CLOUD (Layer C) — Phase C4
  // Physically alters local underwater optical extinction & milky-turquoise volume scattering
  // BEFORE Fresnel sky reflection (so surface reflection naturally overlays submerged bubbles!)
  // =========================================================================
  float activeBubbles = uDebugFlagsC.y * clamp(uBubbleScattering, 0.0, 2.5);
  if (activeBubbles > 0.01 && (foam.subsurfaceBubbles > 0.004 || foam.deepBubbleCloud > 0.004)) {
    float effDepth = max(0.15, uBubbleDepth);
    // Optical transmittance of seawater above Layer B (shallow entrained ~0.18m) & Layer C (deeper cloud ~0.75m)
    vec3 shallowWaterFilter = exp(-uWaterAbsorption * (0.24 * effDepth));
    vec3 deepWaterFilter    = exp(-uWaterAbsorption * (0.85 * effDepth));

    // Physically lit by sky hemisphere + direct sun (attenuated by wave self-shadow) + storm lightning
    float stormBubbleLift = mix(1.0, 2.05, smoothstep(0.60, 0.99, uCloudCoverage));
    vec3 underwaterFlux = (skyAmbient * 0.56 * stormBubbleLift + sunColor * (0.38 + 0.62 * waveShadow) * 0.30)
      + vec3(0.45, 0.64, 0.90) * uLightningFlash * 0.55;

    // Layer B: Luminous translucent pale aqua-seafoam near-surface entrained bubble plume
    vec3 bubLayerBCol = underwaterFlux * shallowWaterFilter * vec3(0.32, 0.60, 0.58);
    // Layer C: Deeper, cooler jade-teal diffused underwater bubble cloud
    vec3 bubLayerCCol = underwaterFlux * deepWaterFilter * vec3(0.13, 0.36, 0.40);

    float optB = 1.0 - exp(-foam.subsurfaceBubbles * 0.92 * activeBubbles);
    float optC = 1.0 - exp(-foam.deepBubbleCloud   * 0.68 * activeBubbles);

    // Entrained bubbles scatter aqua-turquoise radiance smoothly underneath surface lace & Fresnel sky reflection
    waterBody = mix(waterBody, bubLayerCCol, clamp(optC * 0.42, 0.0, 0.46) * uDebugFlagsB.w);
    waterBody = mix(waterBody, bubLayerBCol, clamp(optB * 0.54, 0.0, 0.58) * uDebugFlagsB.w);
  }

  // 6. Physically-Based Schlick Fresnel Water Reflection
  float fresnel = fresnelWater(NdotV);
  float effFresnel = clamp(mix(fresnel, fresnel * 0.85 + 0.022, waterRoughness * 1.15), 0.02, 0.94);
  effFresnel *= smoothstep(0.0, 0.16, waterDepth) * 0.78 + 0.22;

  vec3 activeSkyRefl = skyRefl * uDebugFlagsB.z;
  vec3 cleanWaterColor = mix(waterBody, activeSkyRefl, effFresnel * uDebugFlagsB.z);

  // 7. Brilliant Discrete Multi-Scale Sparkling Sun Glitter
  float directSunBreak = smoothstep(0.16, 0.52, sunVisibility) * clamp(uSunIntensity / 0.6, 0.0, 1.0);
  vec3 waterSpecular = vec3(0.0);

  if (uDebugFlagsB.y > 0.5 && uSunDir.y > -0.02 && directSunBreak > 0.005) {
    vec3 H = normalize(uSunDir + V);
    float F_sun = fresnelWater(max(dot(H, V), 0.0));
    float sunAbove = smoothstep(-0.02, 0.032, uSunDir.y);

    // Toksvig/Kaplanyan-Hill specular anti-aliasing from screen-space normal derivatives (crushes horizon shimmer!)
    vec3 dNdx = dFdx(N);
    vec3 dNdy = dFdy(N);
    float specAAVar = clamp((dot(dNdx, dNdx) + dot(dNdy, dNdy)) * 0.55 * uSpecularFiltering, 0.0, 0.16);

    float NdotH = max(dot(N, H), 0.0);
    float roughWavelet = clamp(sqrt(pow(0.022 + waterRoughness * 0.36, 2.0) + specAAVar), 0.022, 0.28);
    float D_base = distributionGGX(NdotH, roughWavelet);
    float G_base = geometrySmith(NdotV, max(NdotL, 0.01), roughWavelet);
    float specWavelet = min((D_base * G_base * F_sun) / max(4.0 * NdotV * max(NdotL, 0.06), 0.05), 4.5);

    vec2 driftG = uWindDir * (uTime * (0.95 + uWindSpeed * 0.14));
    vec3 cellNear = voronoiF1F2(worldXZ * 6.2 - driftG, 0.94);
    vec3 cellMid  = voronoiF1F2(FBM_ROT * worldXZ * 15.5 + driftG * 1.25, 0.96);
    vec3 cellFar  = voronoiF1F2(FBM_ROT2 * worldXZ * 34.0 - driftG * 1.55, 0.96);

    float phNear = cellNear.z * 6.28318 + uTime * (2.8 + uWindSpeed * 0.24);
    float phMid  = cellMid.z  * 6.28318 - uTime * (3.9 + uWindSpeed * 0.30);
    float phFar  = cellFar.z  * 6.28318 + uTime * (4.7 + uWindSpeed * 0.34);

    float tiltAmp = (0.088 + 0.052 * clamp(uWindSpeed / 14.0, 0.0, 1.2)) * (0.55 + 0.45 * micro.localWind);
    vec2 tNear = vec2(cos(phNear), sin(phNear)) * tiltAmp;
    vec2 tMid  = vec2(sin(phMid),  cos(phMid))  * (tiltAmp * 1.18);
    vec2 tFar  = vec2(cos(phFar), -sin(phFar))  * (tiltAmp * 1.25);

    float wNear = 1.0 - smoothstep(10.0, 52.0, vCamDist);
    float wMid  = (1.0 - smoothstep(45.0, 210.0, vCamDist));
    float wFar  = smoothstep(16.0, 75.0, vCamDist) * (1.0 - smoothstep(240.0, 900.0, vCamDist));

    float maskNear = smoothstep(0.46, 0.12, cellNear.x) * wNear;
    float maskMid  = smoothstep(0.48, 0.14, cellMid.x)  * wMid;
    float maskFar  = smoothstep(0.50, 0.16, cellFar.x)  * wFar;

    vec3 nNear = normalize(N + vec3(tNear.x + micro.capillarySlope.x * 0.45, 0.0, tNear.y + micro.capillarySlope.y * 0.45));
    vec3 nMid  = normalize(N + vec3(tMid.x  + micro.capillarySlope.x * 0.65, 0.0, tMid.y  + micro.capillarySlope.y * 0.65));
    vec3 nFar  = normalize(micro.rippleNormal + vec3(tFar.x, 0.0, tFar.y));

    float glFilter = 1.0 / (1.0 + specAAVar * 6.5 * uSpecularFiltering);
    float dNear = distributionGGX(max(dot(nNear, H), 0.0), 0.016 + specAAVar * 0.18);
    float dMid  = distributionGGX(max(dot(nMid,  H), 0.0), 0.014 + specAAVar * 0.22);
    float dFar  = distributionGGX(max(dot(nFar,  H), 0.0), 0.018 + 0.014 * smoothstep(60.0, 420.0, vCamDist) + specAAVar * 0.30);

    float diamondBoost = 1.0 + 3.2 * step(0.86, fract(cellMid.z * 17.3 + cellNear.z * 9.1));

    float sparkleSum = (
      min(dNear * maskNear * 0.15, 16.0) +
      min(dMid  * maskMid  * 0.13 * diamondBoost, 24.0) +
      min(dFar  * maskFar  * 0.10, 11.0)
    ) * glFilter;

    waterSpecular = sunColor * (specWavelet * 0.16 + sparkleSum * (0.28 + 0.72 * F_sun)) *
      sunAbove * directSunBreak * mix(0.28, 1.0, waveShadow);
    waterSpecular *= (1.0 - uRainIntensity * 0.78);
  }

  // Subtle raindrop surface-impact specular glint
  if (uDebugFlagsB.y > 0.5 && rainRip.w > 0.01) {
    vec3 impactLight = skyAmbient * 1.65 + sunColor * 0.45 + vec3(0.65, 0.80, 1.0) * uLightningFlash * 1.6;
    waterSpecular += impactLight * rainRip.w * 0.24;
  }

  // Storm Lightning Specular Reflection across turbulent waves
  if (uDebugFlagsB.y > 0.5 && uLightningFlash > 0.001) {
    vec3 Ldir = normalize(uLightningDir);
    vec3 H_l = normalize(Ldir + V);
    float lNdotH = max(dot(N, H_l), 0.0);
    float D_l = distributionGGX(lNdotH, clamp(waterRoughness * 1.15 + 0.06, 0.06, 0.38));
    float lSpec = min(D_l * fresnelWater(NdotV) * 0.28, 5.5);
    waterSpecular += vec3(0.62, 0.76, 1.0) * uLightningFlash * (lSpec + 0.12 * effFresnel);
  }

  // Lighting-stage Diagnostic Debug Modes (09, 10, 11, 12, 14)
  if (uDebugView == 8) {
    gl_FragColor = vec4(waterSpecular, 1.0);
    return;
  } else if (uDebugView == 9) {
    gl_FragColor = vec4(skyRefl, 1.0);
    return;
  } else if (uDebugView == 10) {
    gl_FragColor = vec4(waterBody, 1.0);
    return;
  } else if (uDebugView == 11) {
    gl_FragColor = vec4(seabedColor, 1.0);
    return;
  } else if (uDebugView == 13) {
    gl_FragColor = vec4(vec3(pow(effFresnel, 1.6)), 1.0);
    return;
  }

  vec3 oceanColor = cleanWaterColor + waterSpecular;

  // =========================================================================
  // 8. LAYER A: 3-STAGE THICKNESS-SHADED SURFACE FOAM LIGHTING (Phase C3)
  // =========================================================================
  if (uDebugFlagsC.y > 0.5 && foam.finalAlpha > 0.003) {
    vec3 fN = foam.foamNormal;
    float thickNorm = clamp(foam.thickness / 1.15, 0.0, 1.0);
    float fresh = foam.freshness;

    // Reference Linear Albedos calibrated to V4.1 spec:
    // Fresh Sunlit (#F2F5F2), Fresh Ambient (#DCE8E9), Mature (#C7DDE2), Shadow (#91B3C1)
    vec3 freshSunAlb  = vec3(0.89, 0.915, 0.89);
    vec3 freshAmbAlb  = vec3(0.71, 0.81, 0.82);
    vec3 matureAlb    = vec3(0.57, 0.72, 0.76);
    vec3 shadowAlb    = vec3(0.28, 0.45, 0.53);

    // Neutralize cool-white storm foam so storm whitecaps NEVER look artificially bright cyan-blue!
    float stormDesat = smoothstep(0.68, 0.99, uCloudCoverage);
    vec3 stormNeutral = vec3(0.76, 0.79, 0.81);
    vec3 stageAlb = mix(matureAlb, freshSunAlb, smoothstep(0.15, 0.85, fresh * 0.65 + thickNorm * 0.45));
    stageAlb = mix(shadowAlb, stageAlb, smoothstep(0.05, 0.88, thickNorm * 0.85 + 0.15));
    stageAlb = mix(stageAlb, stormNeutral * (0.72 + 0.34 * thickNorm), stormDesat * 0.58);

    float fNdotL = dot(fN, uSunDir);
    float directLit = clamp(fNdotL * 0.55 + 0.45, 0.0, 1.0) * (0.45 + 0.55 * waveShadow);
    float shadowSide = clamp(-fNdotL * 0.5 + 0.5, 0.0, 1.0);
    // Internal thickness self-shadowing: thick mound bottoms/crevices show cool ambient depth while tops catch sun!
    float thicknessAO = mix(0.62, 1.04, smoothstep(0.08, 0.85, thickNorm * 0.72 + fN.y * 0.35));

    // Hemispherical multiple-scattering sky flux (neutral cool-white contrast on dark stormy ocean)
    float stormHemiBoost = mix(1.24, 3.65, smoothstep(0.62, 0.99, uCloudCoverage));
    vec3 hemiIrradiance = (skyZenith * 0.58 + skyHorizon * 0.54) * stormHemiBoost;
    // Slight desaturation of overcast sky tint inside thick aerated foam so whitecaps read natural white/silver-gray!
    float hemiLum = dot(hemiIrradiance, vec3(0.2126, 0.7152, 0.0722));
    vec3 foamSkyFlux = mix(hemiIrradiance, vec3(hemiLum) * vec3(0.96, 0.99, 1.02), stormDesat * 0.52);

    vec3 diffuseSky = mix(matureAlb, freshAmbAlb, fresh) * foamSkyFlux * (0.56 + 0.44 * fN.y) * thicknessAO;
    vec3 diffuseSun = freshSunAlb * sunColor * pow(directLit, 1.18) * (0.44 + 0.14 * fresh);
    // Moderate forward scattering through thin backlit foam edges!
    float fwdScatter = pow(clamp(dot(V, -uSunDir), 0.0, 1.0), 3.0) * (1.0 - thickNorm * 0.55) * directSunBreak;
    vec3 foamForward = vec3(0.88, 0.94, 0.92) * sunColor * fwdScatter * 0.24;
    // Water indirect bounce & cool underside shadow
    vec3 waterBounce = mix(waterBody * 1.45, shadowAlb * foamSkyFlux, 0.62) * (shadowSide * 0.30 + (1.0 - thicknessAO) * 0.28);

    // Wet micro-bubble rim specular glint
    vec3 H_f = normalize(uSunDir + V);
    float fSpec = distributionGGX(max(dot(fN, H_f), 0.0), foam.foamRoughness) * 0.055;
    vec3 bubbleRim = sunColor * (fSpec + foam.bubbleSparkle * 0.12) * directSunBreak;

    vec3 lightningFoam = vec3(0.78, 0.87, 1.0) * uLightningFlash * (0.75 + 0.35 * fN.y);

    vec3 rawFoamLit = (diffuseSky + diffuseSun + foamForward + waterBounce + bubbleRim + lightningFoam) *
      (uFoamBrightness * stageAlb / 0.80);

    // Soft shoulder highlight compression preserves internal 3D foam mounds & bubble crevices through ACES!
    vec3 compressedFoam = rawFoamLit / (1.0 + max(vec3(0.0), rawFoamLit - vec3(0.72)) * 0.42);

    // Dense foam suppresses mirror water specular; thin decaying film preserves partial water glint!
    float specSuppress = clamp(foam.finalAlpha * (0.75 + 0.65 * thickNorm), 0.0, 1.0);
    vec3 underFoamWater = mix(oceanColor, cleanWaterColor * 0.94, specSuppress);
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
