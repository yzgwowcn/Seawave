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
uniform sampler2D uCloudMap;
uniform float uCloudBase;
uniform float uFogDensity;
uniform float uVisibility;
uniform float uWindSpeed;
uniform vec2 uWindDir;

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

// V4.2 / V4.2.1 Coastal Interaction & Diagnostic Uniforms
uniform sampler2D uIrradiance;
uniform float uProjected;
uniform sampler2D uResponse;
uniform sampler2D uCoastSurfaceTex;
float rayDensity(vec2 p) {
  return texture2D(uIrradiance, (p-uCoastBoundsMin)/uCoastBoundsSize).r * 6.;
}
uniform sampler2D uCoastPrevSurfaceTex;
uniform sampler2D uCoastRiseTex;
uniform sampler2D uCoastFlowImpactTex;
uniform sampler2D uCoastWetMemoryTex;
#ifdef SEAWAVE_LIGHT_SHADER
const float uUnderwaterRockSteps=0.;
#else
uniform float uUnderwaterRockSteps;
#endif
#ifdef SEAWAVE_BACKGROUND
const float uEnableUnderwaterRockRefraction = 1.;
#else
uniform float uEnableUnderwaterRockRefraction;
#endif
uniform float uCoastSliceHeight;
uniform float uCoastHistoryChannel;
uniform float uCoastFoamDiagMode;
uniform float uCoastDelta;

varying vec3 vWorldPos;
varying vec2 vRestXZ;
varying vec3 vMacroNormal;
varying float vJacobian;
varying float vCurvature;
varying float vCrestHeight;
varying float vRestDepth;
varying float vCamDist;
varying float vRadialU;
varying float vStretchRatio;
varying float vDistFadeHigh;
varying float vDistFadeAll;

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

// The atlas stores horizontal distances at fixed heights, not a Euclidean
// 3D SDF. Probe successive heights along a cone rather than sphere tracing.
float rockCone(vec3 p, vec3 ray, float distanceXZ, float width) {
  float reach = .048 + max(distanceXZ,0.)*.78;
  float hit = 0.;
  int taps = uUnderwaterRockSteps >= 5. ? 6 : (uUnderwaterRockSteps >= 2. ? 4 : uGridCounts.z);
  for(int i=0;i<taps;++i) {
    vec3 q = p + ray*reach;
    if(q.y>=uSdfHeightParamsA.w || reach>2.35) break;
    float d = sampleRockSdf(q.xz,q.y);
    float r = .038 + reach*width;
    hit = max(hit,(1.-smoothstep(-r,r,d))*(1.-smoothstep(1.3,2.35,reach)));
    reach += max(.068 + .36*reach, .73*d);
  }
  return hit;
}

// R: blocked sky hemisphere, G: reflected basalt, B: shadow along the sun.
// Evaluate at displaced water height, including the camera-facing wall.
vec3 waterlineOcclusion(vec3 p, vec3 ray, float roughness) {
  float edge = coastEdgeFade(p.xz);
  if(edge<=0. || p.y>=uSdfHeightParamsA.w) return vec3(0.);
  float d = sampleRockSdf(p.xz,p.y);
  if(d>=1.48) return vec3(0.);
  float fade = edge*(1.-smoothstep(.97,1.48,d));
  float ao = 0.;
  if(d<.68) {
    float lip = sampleRockSdf(p.xz,p.y+.085);
    float wall = sampleRockSdf(p.xz,p.y+.31);
    ao = .46*(1.-smoothstep(-.045,.19,d))
       + .35*(1.-smoothstep(.0,.38,lip))
       + .19*(1.-smoothstep(.0,.68,wall));
    ao *= 1.-smoothstep(.50,.68,d);
  }
  float mirror = rockCone(p,ray,d,.068+roughness*.52);
  float shade = rockCone(p,uSunDir,d,.068);
  return vec3(ao,mirror,shade)*fade;
}

void main() {
  vec2 worldXZ = vWorldPos.xz;
  float seabedY = getSeabedHeight(worldXZ);
  float shoreDist = getShorelineDistance(worldXZ);
  float actualDepth = vWorldPos.y - seabedY;

  if (actualDepth <= -0.02) {
    discard;
  }
  if (uDebugView == 49) {
    gl_FragColor = vec4(.025,.23,.73,smoothstep(-.01,.025,actualDepth));
    return;
  }
  if (uDebugView == 46) {
    float f = rayDensity(worldXZ) * coastEdgeFade(worldXZ) * uProjected;
    gl_FragColor = vec4(vec3(.06,.23,.32)*min(f,1.) + vec3(.42,.34,.18)*max(0.,f-1.),1.);
    return;
  }
  if (uDebugView == 47) {
    float vResponse = texture2D(uResponse,(worldXZ-uCoastBoundsMin)/uCoastBoundsSize).r * coastEdgeFade(worldXZ);
    gl_FragColor = vec4(vec3(.025,.05,.085) + vec3(1.,.47,.08)*max(0.,vResponse*32.)
        + vec3(.05,.65,1.)*max(0.,-vResponse*32.),1.);
    return;
  }
  float shoreAlpha = smoothstep(-0.018, 0.055, actualDepth);
  float waterDepth = max(0.005, actualDepth);

  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 macroN = normalize(vMacroNormal);

  // 1. Multi-Scale Grid-Free Micro-Surface Normals (2-100cm + Toksvig variance) + Rain Ripples
  MicroSurfaceResult micro = evaluateMicroSurfaceDetail(
    macroN,
    vWorldPos,
    vRestXZ,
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

  // 2. Evaluate Deformation-Aware Multi-Scale Porous Foam & Persistent History
  FoamEvaluation foam = evaluateOceanFoamV2(
    vWorldPos,
    vRestXZ,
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

  // Physical Toksvig / LEAN Variance-to-Roughness transfer + Spatial Wind Variation:
  // As unresolved high-frequency ripples drop below pixel footprint at distance/grazing angles,
  // `micro.filteredVar` increases smoothly in variance space: alpha_eff = sqrt(alpha_base^2 + var)!
  float windRoughMod = mix(0.46, 1.36, clamp((micro.localWind - 0.30) / 1.24, 0.0, 1.0));
  float baseRough = uSurfaceRoughness * windRoughMod + clamp(uWindSpeed / 28.0, 0.0, 1.0) * 0.030 * windRoughMod;
  float waterRoughness = clamp(
    sqrt(baseRough * baseRough + micro.filteredVar * 1.18) + rainRip.z,
    0.014,
    0.54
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
    // 20. Wave Jacobian Determinant: blue/teal = healthy (J>=0.8), yellow = compressed (0.2..0.5), red = near-zero (0..0.2), BRIGHT MAGENTA = FOLDED (J <= 0)!
    vec3 jCol;
    if (vJacobian <= 0.0) {
      jCol = vec3(1.0, 0.05, 0.85); // Self-folding / inverted vertices!
    } else {
      float t = clamp(1.0 - vJacobian, 0.0, 1.0);
      jCol = debugHeatRamp(t);
    }
    gl_FragColor = vec4(pow(jCol, vec3(2.0)) * 0.92, 1.0);
    return;
  } else if (uDebugView == 20) {
    // 21. Spatial Wind Variation Field
    gl_FragColor = vec4(pow(debugHeatRamp(clamp(micro.localWind * 0.65, 0.0, 1.0)), vec3(2.0)) * 0.88, 1.0);
    return;
  } else if (uDebugView == 21) {
    // 22. Wireframe (color-coded by Jacobian folding risk: cyan healthy -> yellow steep -> magenta folded)
    vec3 wCol = vJacobian <= 0.0 ? vec3(1.0, 0.1, 0.85) : mix(vec3(0.25, 0.85, 0.95), vec3(1.0, 0.45, 0.12), clamp(1.0 - vJacobian, 0.0, 1.0));
    gl_FragColor = vec4(pow(wCol, vec3(2.0)) * 0.92, 1.0);
    return;
  } else if (uDebugView == 22) {
    // 23. Displaced Position (3D displaced XYZ repeating 2m bands, Y height highlighted in G)
    vec3 dp = vec3(fract(vWorldPos.x * 0.25), fract(vWorldPos.y * 0.5 + 0.5), fract(vWorldPos.z * 0.25));
    gl_FragColor = vec4(pow(dp, vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 23) {
    // 24. Surface Slope (macro slope magnitude: 0 deg blue -> 30 deg green -> 55+ deg red)
    float slopeAng = acos(clamp(macroN.y, -1.0, 1.0)) / 1.05; // normalized ~60 deg = 1.0
    gl_FragColor = vec4(pow(debugHeatRamp(clamp(slopeAng, 0.0, 1.0)), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 24) {
    // 25. Triangle Stretch Ratio (1.0 = isotropic blue, 2.5 = yellow, 5.0+ = red/magenta extreme stretch)
    vec3 dPdx = dFdx(vWorldPos);
    vec3 dPdy = dFdy(vWorldPos);
    vec2 dRdx = dFdx(vRestXZ);
    vec2 dRdy = dFdy(vRestXZ);
    float s1 = length(dPdx) / max(length(dRdx), 1e-4);
    float s2 = length(dPdy) / max(length(dRdy), 1e-4);
    float screenStretch = max(max(s1, s2), max(s1, s2) / max(min(s1, s2), 0.1));
    float combinedStretch = max(vStretchRatio, clamp(screenStretch, 1.0, 10.0));
    float stNorm = clamp((combinedStretch - 1.0) / 3.5, 0.0, 1.0);
    vec3 stCol = combinedStretch > 4.5 ? vec3(1.0, 0.08, 0.80) : debugHeatRamp(stNorm);
    gl_FragColor = vec4(pow(stCol, vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 25) {
    // 26. Foam UV (checkerboard + grid lines of actual micro/meso foam UV on wave walls!)
    vec2 fuv = foam.foamUvDebug * 1.5;
    vec2 chk = floor(fuv * 4.0);
    float checker = mod(chk.x + chk.y, 2.0);
    vec2 gln = abs(fract(fuv * 2.0) - 0.5);
    float gridLine = smoothstep(0.42, 0.48, max(gln.x, gln.y));
    vec3 fuvCol = mix(vec3(fract(fuv.x), fract(fuv.y), 0.25), vec3(0.12, 0.16, 0.22), checker * 0.55);
    fuvCol = mix(fuvCol, vec3(1.0, 0.95, 0.85), gridLine * 0.85);
    gl_FragColor = vec4(pow(clamp(fuvCol, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 26) {
    // 27. Normal Direction (final combined world normal N in [0,1])
    vec3 visN = N * 0.5 + 0.5;
    gl_FragColor = vec4(pow(clamp(visN, 0.0, 1.0), vec3(2.0)) * 0.92, 1.0);
    return;
  } else if (uDebugView == 27) {
    // 28. LOD Level Debug (radial mesh rings + logarithmic distance bands)
    float ringBand = fract(vRadialU * 24.0);
    float ringLine = smoothstep(0.90, 0.98, ringBand);
    float distLog = clamp(log2(max(vCamDist, 1.0)) / 12.0, 0.0, 1.0);
    vec3 lodCol = debugHeatRamp(distLog) * (0.72 + 0.28 * step(0.5, ringBand)) + vec3(ringLine * 0.45);
    gl_FragColor = vec4(pow(clamp(lodCol, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 28) {
    // 29. Distance Fade (R = 1-distFadeHigh, G = distFadeHigh, B = distFadeAll)
    vec3 dfCol = vec3(1.0 - vDistFadeHigh, vDistFadeHigh, vDistFadeAll);
    gl_FragColor = vec4(pow(clamp(dfCol, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 29) {
    // 30. Normal Variance (filteredVar + screen-space normal derivative variance)
    vec3 dNdx = dFdx(N);
    vec3 dNdy = dFdy(N);
    float aaVar = (dot(dNdx, dNdx) + dot(dNdy, dNdy)) * 0.55 * uSpecularFiltering;
    float totalVar = clamp(micro.filteredVar * 4.0 + aaVar * 3.0, 0.0, 1.0);
    gl_FragColor = vec4(pow(debugHeatRamp(totalVar), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 30) {
    // 31. Global Foam Simulation Weight w (green w=1 inside rocks & open sea, red transition border, dark blue outside)
    vec2 huv = foam.histUvOut;
    float inBox = foam.inSimBoxOut;
    float edgeZone = smoothstep(0.0, 0.1, inBox) * (1.0 - smoothstep(0.9, 1.0, inBox));
    vec3 bCol = mix(vec3(0.05, 0.12, 0.35), vec3(0.12, 0.68, 0.42), inBox);
    bCol = mix(bCol, vec3(1.0, 0.22, 0.12), edgeZone);
    vec2 g = abs(fract(huv * 16.0) - 0.5);
    float gl = smoothstep(0.45, 0.49, max(g.x, g.y)) * step(0.01, inBox);
    bCol += vec3(gl * 0.35);
    gl_FragColor = vec4(pow(clamp(bCol, 0.0, 1.0), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 31) {
    // 32. Fog Factor (0 = clear blue -> 1 = full horizon fog red/yellow)
    float fFac = computeAtmosphereFogFactor(vCamDist, vWorldPos.y, uVisibility, uFogDensity, uRainIntensity);
    gl_FragColor = vec4(pow(debugHeatRamp(fFac), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 32) {
    // 33. Analytical Foam Generation (instantaneous analytical breaking & surf trigger mask)
    gl_FragColor = vec4(pow(debugHeatRamp(clamp(foam.genMask, 0.0, 1.0)), vec3(2.0)) * 0.9, 1.0);
    return;
  } else if (uDebugView == 33) {
    // 34. Foam Age / Freshness (masked by active foam: Red=Fresh, Yellow=Mature, Cyan=Decaying)
    float hasFoam = smoothstep(0.02, 0.18, max(foam.density, foam.historyRGB.r));
    vec3 ageCol = mix(vec3(0.08, 0.55, 0.85), vec3(0.98, 0.82, 0.16), smoothstep(0.05, 0.55, foam.freshness));
    ageCol = mix(ageCol, vec3(0.98, 0.18, 0.10), smoothstep(0.55, 0.92, foam.freshness));
    gl_FragColor = vec4(pow(ageCol * hasFoam + vec3(0.03, 0.05, 0.09) * (1.0 - hasFoam), vec3(2.0)) * 0.92, 1.0);
    return;
  } else if (uDebugView == 34) {
    // 35. Foam Micro Detail (R=microBubbles, G=mesoNetwork, B=poreHoles)
    gl_FragColor = vec4(pow(clamp(foam.microDetailDebug, 0.0, 1.0), vec3(2.0)) * 0.92, 1.0);
    return;
  } else if (uDebugView == 36) {
    // 37. Rock Slice & Zero Iso-contour (SDF at uCoastSliceHeight)
    float inDom = coastDomainMask(worldXZ);
    if (inDom < 0.5) {
      gl_FragColor = vec4(0.03, 0.05, 0.09, 1.0);
      return;
    }
    float d = sampleRockSdf(worldXZ, uCoastSliceHeight);
    vec3 col = d < 0.0
      ? mix(vec3(0.85, 0.18, 0.10), vec3(0.35, 0.04, 0.04), clamp(-d / 0.8, 0.0, 1.0))
      : mix(vec3(0.10, 0.65, 0.85), vec3(0.04, 0.10, 0.28), clamp(d / 1.5, 0.0, 1.0));
    // Crisp zero-contour line + 0.25m iso-rings + 0.5m world grid
    float zeroLine = 1.0 - smoothstep(0.0, 0.032, abs(d));
    float isoRing = (1.0 - smoothstep(0.0, 0.016, abs(fract(abs(d) * 4.0) - 0.5) * 0.25)) * 0.28;
    vec2 g = abs(fract(worldXZ * 2.0) - 0.5);
    float grid = smoothstep(0.46, 0.495, max(g.x, g.y)) * 0.22;
    col = mix(col + vec3(isoRing + grid), vec3(1.0, 1.0, 1.0), zeroLine);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  } else if (uDebugView == 37) {
    // 38. Real Waterline & Rock Base Profile (ocean height eta, seabed contours, rock contact line)
    float d = sampleRockSdf(worldXZ, vWorldPos.y);
    float wlContact = (1.0 - smoothstep(0.0, 0.05, abs(d))) * coastDomainMask(worldXZ);
    float depthBand = fract(waterDepth * 2.0);
    float depthLine = smoothstep(0.92, 0.98, depthBand) * 0.35;
    vec3 col = debugHeatRamp(clamp((vWorldPos.y + 0.6) / 1.6, 0.0, 1.0)) * 0.65 + vec3(depthLine);
    col = mix(col, vec3(0.0, 1.0, 1.0), wlContact);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  } else if (uDebugView == 38) {
    // 39. Local Coastal Velocity (direction color wheel + flow streak arrows + invalid/solid mask)
    float inDom = coastDomainMask(worldXZ);
    if (inDom < 0.5) {
      gl_FragColor = vec4(0.03, 0.05, 0.09, 1.0);
      return;
    }
    vec2 cUv = clamp(worldXZToCoastUv(worldXZ), 0.001, 0.999);
    vec4 flow = decodeCoastFlow(texture2D(uCoastFlowImpactTex, cUv));
    if (flow.a < 0.5) {
      gl_FragColor = vec4(0.16, 0.04, 0.06, 1.0);
      return;
    }
    vec2 vel = flow.rg;
    float spd = length(vel);
    vec2 dir = spd > 0.01 ? vel / spd : vec2(0.0, 1.0);
    // Directional arrow cell pattern in 0.45m tiles
    vec2 cellP = fract(worldXZ / 0.45) - 0.5;
    vec2 rotP = vec2(dot(cellP, dir), dot(cellP, vec2(-dir.y, dir.x)));
    float shaft = (1.0 - smoothstep(0.04, 0.08, abs(rotP.y))) * step(-0.32, rotP.x) * step(rotP.x, 0.25);
    float head = (1.0 - smoothstep(0.0, 0.04, abs(rotP.y) - max(0.0, 0.28 - rotP.x) * 0.7)) * step(0.05, rotP.x) * step(rotP.x, 0.30);
    float arrow = clamp(max(shaft, head) * smoothstep(0.04, 0.25, spd), 0.0, 1.0);
    vec3 dirCol = vec3(dir.x * 0.5 + 0.5, dir.y * 0.5 + 0.5, clamp(spd * 0.45, 0.0, 1.0));
    vec3 outCol = mix(dirCol * (0.25 + 0.75 * clamp(spd * 0.6, 0.0, 1.0)), vec3(1.0, 1.0, 0.95), arrow * 0.85);
    gl_FragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
  } else if (uDebugView == 39) {
    // 40. Collision Injection (R = vIn, G = filtered rise from Pass 1.5, B = impact I, bright white where I > 0.35)
    float inDom = coastDomainMask(worldXZ);
    if (inDom < 0.5) {
      gl_FragColor = vec4(0.02, 0.03, 0.06, 1.0);
      return;
    }
    vec2 cUv = clamp(worldXZToCoastUv(worldXZ), 0.001, 0.999);
    vec4 sNow = decodeCoastSurface(texture2D(uCoastSurfaceTex, cUv));
    vec4 rState = decodeCoastRise(texture2D(uCoastRiseTex, cUv));
    vec4 flow = decodeCoastFlow(texture2D(uCoastFlowImpactTex, cUv));
    vec3 nInfo = sampleRockSdfNormal(worldXZ, sNow.r, 0.08);
    float vIn = max(0.0, -dot(sNow.gb, nInfo.xy)) * step(0.15, nInfo.z);
    float rise = max(0.0, rState.r);
    float imp = flow.b * flow.a;
    vec3 col = vec3(clamp(vIn * 0.7, 0.0, 1.0), clamp(rise * 1.2, 0.0, 1.0), clamp(imp, 0.0, 1.0));
    col = mix(col, vec3(1.0, 1.0, 1.0), smoothstep(0.32, 0.75, imp));
    gl_FragColor = vec4(col, 1.0);
    return;
  } else if (uDebugView == 40) {
    // 41. Local Rock Foam History (selectable channel R=0 Density, G=1 Freshness, B=2 Bubbles, A=3 Thickness)
    float inDom = coastDomainMask(worldXZ);
    if (inDom < 0.5) {
      gl_FragColor = vec4(0.02, 0.03, 0.06, 1.0);
      return;
    }
    vec2 cUv = clamp(worldXZToCoastUv(worldXZ), 0.001, 0.999);
    vec4 lf = texture2D(uCoastRockFoamTex, cUv);
    float val = lf.r;
    if (uCoastHistoryChannel > 2.5) val = lf.a;
    else if (uCoastHistoryChannel > 1.5) val = lf.b;
    else if (uCoastHistoryChannel > 0.5) val = lf.g;
    gl_FragColor = vec4(debugHeatRamp(clamp(val, 0.0, 1.0)), 1.0);
    return;
  } else if (uDebugView == 41) {
    // 42. Foam Composition & V4.2.1 Diagnostic Sub-modes:
    // 0 = ComposeRGB (R=globalHist*w, G=instantSource, B=localD; contour at w=0.5)
    // 1 = localAdd | 2 = webMask | 3 = finalAlpha | 4 = localDiff (localOn - localOff)
    if (uCoastFoamDiagMode > 3.5) {
      gl_FragColor = vec4(debugHeatRamp(clamp(foam.localDiffOut * 2.0, 0.0, 1.0)), 1.0);
      return;
    } else if (uCoastFoamDiagMode > 2.5) {
      gl_FragColor = vec4(debugHeatRamp(clamp(foam.finalAlpha, 0.0, 1.0)), 1.0);
      return;
    } else if (uCoastFoamDiagMode > 1.5) {
      gl_FragColor = vec4(debugHeatRamp(clamp(foam.webMaskOut, 0.0, 1.0)), 1.0);
      return;
    } else if (uCoastFoamDiagMode > 0.5) {
      gl_FragColor = vec4(debugHeatRamp(clamp(foam.localAddOut, 0.0, 1.0)), 1.0);
      return;
    }
    vec4 cd = foam.composeDebug;
    float wLine = 1.0 - smoothstep(0.0, 0.035, abs(cd.w - 0.5));
    vec3 col = vec3(clamp(cd.r, 0.0, 1.0), clamp(cd.g, 0.0, 1.0), clamp(cd.b, 0.0, 1.0));
    col = mix(col, vec3(1.0, 1.0, 0.2), wLine * 0.75);
    gl_FragColor = vec4(col, 1.0);
    return;
  } else if (uDebugView == 42) {
    // 43. Wetness Memory (water-side companion: shows live waterline & impact memory around rocks)
    float inDom = coastDomainMask(worldXZ);
    if (inDom < 0.5) {
      gl_FragColor = vec4(0.03, 0.05, 0.08, 1.0);
      return;
    }
    vec2 cUv = clamp(worldXZToCoastUv(worldXZ), 0.001, 0.999);
    vec4 wet = decodeCoastWet(texture2D(uCoastWetMemoryTex, cUv));
    vec3 col = vec3(clamp((wet.r + 0.5) * 0.65, 0.0, 1.0), clamp(wet.g, 0.0, 1.0), clamp(wet.b, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
    return;
  } else if (uDebugView == 43) {
    // 44. Particle Events (ocean base dimmed with active I>=0.32 trigger segments highlighted in bright magenta/orange)
    float inDom = coastDomainMask(worldXZ);
    vec3 baseCol = vec3(0.04, 0.08, 0.13);
    if (inDom > 0.5) {
      vec2 cUv = clamp(worldXZToCoastUv(worldXZ), 0.001, 0.999);
      vec4 flow = decodeCoastFlow(texture2D(uCoastFlowImpactTex, cUv));
      float trig = smoothstep(0.28, 0.52, flow.b * flow.a);
      baseCol = mix(baseCol, vec3(1.0, 0.35, 0.85), trig);
    }
    gl_FragColor = vec4(baseCol, 1.0);
    return;
  } else if (uDebugView == 45) {
    // 46. Actual Triangle Signed Area Ratio Jtri = area2(p0,p1,p2) / area2(q0,q1,q2) via exact barycentric screen derivatives!
    vec2 dPdx = dFdx(vWorldPos.xz);
    vec2 dPdy = dFdy(vWorldPos.xz);
    vec2 dQdx = dFdx(vRestXZ);
    vec2 dQdy = dFdy(vRestXZ);
    float areaP = dPdx.x * dPdy.y - dPdx.y * dPdy.x;
    float areaQ = dQdx.x * dQdy.y - dQdx.y * dQdy.x;
    float jTri = abs(areaQ) > 1e-10 ? (areaP / areaQ) : 1.0;
    vec3 col;
    if (jTri <= 0.0) {
      col = vec3(1.0, 0.05, 0.88); // Folded triangle (Jtri <= 0)
    } else if (jTri < 0.05) {
      col = vec3(1.0, 0.12, 0.08); // Near-degenerate (0 < Jtri < 0.05)
    } else {
      col = debugHeatRamp(clamp(1.0 - jTri, 0.0, 1.0));
    }
    gl_FragColor = vec4(col, 1.0);
    return;
  }

  float NdotV = clamp(dot(N, V), 0.001, 1.0);
  float NdotL = max(dot(N, uSunDir), 0.0);

  // 3. Cloud Shadow Occlusion & Solar Radiance
  float sunVisibility = cloudSunVisibility(uCloudMap,worldXZ,uSunDir,uCloudBase,uCloudCoverage,uCloudDensity);

  if (uDebugView == 50) {
    gl_FragColor=vec4(vec3(sunVisibility*smoothstep(-.00465,.00465,uSunDir.y)),1.);
    return;
  }
  // Resolve the environment at a slightly broader footprint than sun glitter.
  // Smooth the facet slopes before reflection instead of blurring the image.
  // Kaplanyan-Hill screen-space normal-derivative specular anti-aliasing
  vec3 dNdx = dFdx(N);
  vec3 dNdy = dFdy(N);
  float specAAVar = clamp((dot(dNdx, dNdx) + dot(dNdy, dNdy)) * 0.42 * uSpecularFiltering, 0.0, 0.14);

  // Filter unresolved slopes using the same variance as the solar lobe.
  float unresolved = smoothstep(.0006,.021,specAAVar);
  float spread = smoothstep(5.,85.,vCamDist);
  // At elevated viewpoints more capillaries fall within a pixel. Filter
  // the reflected sky while leaving the independent solar facets intact.
  float elevated = smoothstep(2.4,5.6,uCameraPos.y) * smoothstep(7.,23.,vCamDist);
  float slopeFilter = .14+.24*spread+.23*unresolved+.23*elevated;
  vec3 envN = normalize(mix(N,macroN,slopeFilter));
  vec3 R = reflect(-V,envN);
  float below = 1.-smoothstep(-.16,.045,R.y);
  R = normalize(vec3(R.x,max(R.y,.012),R.z));
  vec3 occlusion = waterlineOcclusion(vWorldPos,R,waterRoughness);
  if (uDebugView == 48) {
    gl_FragColor = vec4(occlusion,1.);
    return;
  }
  sunVisibility *= 1.-.70*occlusion.z;
  vec3 sunColor = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * sunVisibility * uColorTempTint;

  // 4. Roughness-Convolved Dynamic Sky + Cloud Environment Reflection (eliminates distant horizontal reflection bands!)

  // Roughness-convolved reflection lobe: as Toksvig roughness grows at grazing/distant angles,
  // the reflected sky lobe integrates smoothly upward rather than snapping to a flat horizon mirror!
  float lobeLift = waterRoughness * (0.34 + 0.42 * (1.0 - NdotV));
  vec3 R_lobe = normalize(vec3(R.x, max(R.y + lobeLift, 0.035), R.z));

  vec3 skyReflSharp = computeSkyRadiance(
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
  vec3 skyReflBroad = computeSkyRadiance(
    R_lobe,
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

  float roughConvMix = smoothstep(0.03, 0.36, waterRoughness);
  vec3 skyRefl = mix(skyReflSharp, skyReflBroad, roughConvMix * 0.68);

  // Premultiplied radiance and transmittance are filtered together. The
  // water samples the same hemisphere as the sky, including off-camera clouds.
  vec3 cloudRay = normalize(mix(R,R_lobe,roughConvMix*.52));
  float lod = clamp(log2(1. + float(textureSize(uCloudMap,0).x)*(waterRoughness*waterRoughness*.15+specAAVar*.19)),0.,6.);
  skyRefl = cloudySky(uCloudMap,cloudRay,skyRefl,lod);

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
  skyZenith = mix(skyZenith,cloudySky(uCloudMap,vec3(0.,.88,-.47),skyZenith,7.),.28);
  skyHorizon = mix(skyHorizon,cloudySky(uCloudMap,vec3(0.,.24,-.97),skyHorizon,7.),.28);
  vec3 skyAmbient = mix(skyHorizon, skyZenith, 0.52);
  // Rays below the local horizon meet neighbouring waves. Nearby basalt
  // replaces the sky in the reflection lobe, even when the rock is off screen.
  skyRefl = mix(skyRefl,skyAmbient*vec3(.24,.42,.50),below*.67);
  vec3 basalt = skyAmbient*vec3(.105,.107,.118) + sunColor*.042*max(0.,-dot(R,uSunDir));
  skyRefl = mix(skyRefl,basalt,occlusion.y*.89);
  skyAmbient *= 1.-.39*occlusion.x;
  skyRefl *= 1.-.38*occlusion.x;

  // 5. Beer-Lambert Water Volume Optics, Underwater Rock-Base Refraction (Section 9.2) & Optical Caustics
  // Average the unresolved capillary slopes for transmission only. The
  // reflected sky and glints still use the full detail normal.
  vec3 transmissionN = normalize(mix(macroN, N, mix(1., .32, uProjected * coastEdgeFade(worldXZ))));
  vec3 refrDir = refract(-V, transmissionN, 0.75);
  float refrVertical = max(0.24, -refrDir.y);
  float opticalPath = waterDepth / refrVertical;
  vec3 transmittance = exp(-uWaterAbsorption * opticalPath);

  vec3 seabedColor = vec3(0.0);
  float underwaterRockHit = 0.0;
  float underwaterHitDist = opticalPath;
  float contactShadowVis = 0.0;

  if (waterDepth < 9.5) {
    vec2 refrXZ = worldXZ + refrDir.xz * min(waterDepth * 0.72, 1.7);
    float sandGrain = fbm2D(refrXZ * 1.8);
    float pebbleVar = valueNoise2D(refrXZ * 9.5);
    vec3 sandAlbedo = mix(vec3(0.095, 0.088, 0.072), vec3(0.162, 0.145, 0.114), sandGrain * 0.68 + pebbleVar * 0.32);

    float inCoastDom = coastDomainMask(worldXZ);
    float sunShift = 0.25;
    vec2 shadowProbeXZ = refrXZ - normalize(uSunDir.xz + vec2(1e-4)) * sunShift;

    // V4.2 Underwater Rock-Base SDF Refraction & Directional Contact Shadow (replaces legacy radial dark circle!)
    if (uEnableUnderwaterRockRefraction > 0.5 && inCoastDom > 0.5) {
      float seabedRockD = sampleRockSdf(shadowProbeXZ, seabedY + 0.04);
      float rockContactAO = 1.0 - smoothstep(0.0, 0.58, max(0.0, seabedRockD));
      contactShadowVis = rockContactAO;
      sandAlbedo = mix(sandAlbedo, sandAlbedo * vec3(0.32, 0.36, 0.38), rockContactAO * 0.68);

      if (uUnderwaterRockSteps >= 2.0) {
        // Uniform-step march along refracted ray (horizontal SDF is not a 3D sphere-trace bound!)
        // On first entry into solid rock (d < 0), refine with 2 binary-search bisections.
        float tMax = min(opticalPath, 3.6);
        int steps = uUnderwaterRockSteps >= 5.0 ? 6 : 3;
        float tPrev = 0.0;
        float dPrev = sampleRockSdf(vWorldPos.xz, vWorldPos.y);
        vec3 hitPos = vWorldPos;
        bool hit = false;

        for (int s = 1; s <= 6; s++) {
          if (s > steps) break;
          float tCurr = (float(s) / float(steps)) * tMax;
          vec3 pCurr = vWorldPos + refrDir * tCurr;
          float dCurr = sampleRockSdf(pCurr.xz, pCurr.y);
          if (dCurr < 0.0 && dPrev >= -0.02) {
            // 2-step binary refinement
            float lo = tPrev;
            float hi = tCurr;
            for (int r = 0; r < 2; r++) {
              float mid = 0.5 * (lo + hi);
              vec3 pMid = vWorldPos + refrDir * mid;
              if (sampleRockSdf(pMid.xz, pMid.y) < 0.0) {
                hi = mid;
              } else {
                lo = mid;
              }
            }
            underwaterHitDist = hi;
            hitPos = vWorldPos + refrDir * hi;
            hit = true;
            break;
          }
          tPrev = tCurr;
          dPrev = dCurr;
        }

        if (hit) {
          underwaterRockHit = 1.0;
          refrXZ = hitPos.xz;
          // Recompute exact Beer-Lambert transmittance for the shorter underwater path to the rock base!
          transmittance = exp(-uWaterAbsorption * underwaterHitDist);
          float rockTex = fbm2D(hitPos.xz * 2.6 + vec2(hitPos.y * 3.2));
          vec3 submergedRockAlb = mix(vec3(0.055, 0.064, 0.068), vec3(0.118, 0.110, 0.095), rockTex);
          // Subtle submerged olive algae tint on upper submerged shelves
          float algaeBand = 1.0 - smoothstep(0.05, 0.55, abs(hitPos.y + 0.18));
          submergedRockAlb = mix(submergedRockAlb, vec3(0.045, 0.078, 0.044), algaeBand * 0.42);
          sandAlbedo = submergedRockAlb;
        }
      } else {
        // Low-tier approximation: blend rock footing tint using seabed SDF contour
        float baseRockMask = 1.0 - smoothstep(-0.08, 0.28, sampleRockSdf(refrXZ, seabedY + 0.08));
        underwaterRockHit = baseRockMask;
        sandAlbedo = mix(sandAlbedo, vec3(0.062, 0.072, 0.076), baseRockMask * 0.85);
      }
    } else if (uEnableUnderwaterRockRefraction < 0.5) {
      float rBase = getRockBaseShadow(refrXZ);
      sandAlbedo = mix(sandAlbedo, vec3(0.032, 0.034, 0.036), rBase * 0.75);
    }

    // Significantly attenuate caustics under Overcast, Rainy, and Storm clouds
    float causticVis = pow(sunVisibility, 2.4) *
      clamp(1.0 - uWaterTurbidity * 1.35, 0.05, 1.0) *
      smoothstep(0.02, 0.16, uSunDir.y) *
      (1.0 - uRainIntensity * 0.85);

    float caustics = 0.0;
    if (causticVis > 0.01 && uDebugFlagsC.x > 0.5) {
      float projected = uProjected * coastEdgeFade(refrXZ);
      if (projected < 1.) {
        caustics = computeOpticalCaustics(refrXZ, N, underwaterHitDist, uTime, uSunDir, uWindDir);
      }
      if (projected > 0.) {
        float excess = max(0., rayDensity(refrXZ)-1.);
        caustics = mix(caustics, 2.5*excess/(1.+excess), projected);
      }
      // Attenuate caustics gently on dark submerged rock flanks
      caustics *= mix(1.0, 0.55, underwaterRockHit);
    }
    float causticDepthFade = exp(-underwaterHitDist * 0.78) * smoothstep(0.04, 0.24, underwaterHitDist);

    vec3 seabedLight = skyAmbient * 0.52 + sunColor * (0.36 + caustics * 1.15 * causticDepthFade * causticVis);
    seabedColor = sandAlbedo * seabedLight;
  }

  // Diagnostic Debug View 44: Underwater Rock Hit, Transmission Path & Contact Occlusion
  if (uDebugView == 44) {
    vec3 dbg = vec3(0.04, 0.12, 0.26);
    if (underwaterRockHit > 0.05) {
      float pathNorm = clamp(underwaterHitDist / 2.2, 0.0, 1.0);
      dbg = mix(vec3(0.10, 0.96, 0.55), vec3(0.95, 0.45, 0.10), pathNorm) * underwaterRockHit;
    } else {
      dbg = mix(dbg, vec3(0.75, 0.22, 0.85), contactShadowVis * 0.85);
    }
    gl_FragColor = vec4(dbg, 1.0);
    return;
  }

  // Deep ocean volume in-scattering + Wave Self-Shadowing:
  float waveShadow = computeWaveSelfShadow(
    worldXZ,
    vCrestHeight,
    macroN,
    uSunDir,
    uTime,
    uWaveShadowStrength * uDebugFlagsA.x
  );
  // Gently converge wave self-shadowing & trough AO toward their true spatial mean at long range
  // so distant swells never form dark or bright horizontal bands in Water Refraction!
  float farShadowFade = 1.0 - smoothstep(65.0, 260.0, vCamDist) * 0.85;
  float effWaveShadow = mix(0.82, waveShadow, farShadowFade);

  float troughAO = mix(0.72, 1.06, smoothstep(-0.35, 0.45, vCrestHeight / max(0.28, uWaveHeight * 0.72)));
  troughAO = mix(troughAO, 0.88, smoothstep(65.0, 260.0, vCamDist));
  float waveSlopeLight = (0.44 + 0.56 * clamp(dot(macroN, uSunDir) * 0.65 + 0.35, 0.0, 1.0)) * troughAO;
  vec3 deepScatter = uWaterScattering * (skyAmbient * (0.72 * troughAO) + sunColor * (0.24 + 0.28 * NdotL) * effWaveShadow) * waveSlopeLight;
  float depthWeight = mix(1.08, 0.52, smoothstep(1.8, 22.0, waterDepth));
  deepScatter *= depthWeight;

  // Translucent Wave Crest Backlit Subsurface Transmission:
  // Fades COMPLETELY to 0.0 by 115m (eliminates the distant neon turquoise/orange horizontal stripe!)
  float crestElev = smoothstep(0.14, 0.62, vCrestHeight / max(0.28, uWaveHeight * 0.78));
  float crestThinness = smoothstep(0.04, 0.38, vCurvature + max(0.0, crestElev) * 0.16);
  vec3 backLightDir = normalize(uSunDir + macroN * 0.42);
  float backScatter = pow(clamp(dot(V, -backLightDir), 0.0, 1.0), 3.6);
  float grazeLift = pow(1.0 - NdotV, 2.4) * max(0.0, dot(macroN, uSunDir)) * 0.28;
  float sssDistFade = 1.0 - smoothstep(20.0, 115.0, vCamDist);
  float sssMask = crestElev * (0.40 + 0.60 * crestThinness) * (backScatter * 1.85 + grazeLift) *
    smoothstep(0.55, 2.8, waterDepth) * sssDistFade * uCrestTransmission * (0.55 + 0.45 * effWaveShadow);

  float sunsetWarm = smoothstep(0.24, 0.015, uSunDir.y);
  vec3 sssTint = mix(
    vec3(0.015, 0.38, 0.33),
    vec3(0.52, 0.20, 0.038),
    sunsetWarm * 0.76
  );
  vec3 crestSSS = sssTint * sunColor * sssMask * (0.85 + 0.40 * (1.0 - uWaterTurbidity));

  vec3 waterBody = (seabedColor * transmittance + deepScatter * (1.0 - transmittance) + crestSSS) * uDebugFlagsB.w;

  // =========================================================================
  // 5B. SUBSURFACE BUBBLE LAYER (Layer B) & DEEP BUBBLE CLOUD (Layer C)
  // =========================================================================
  float activeBubbles = uDebugFlagsC.y * clamp(uBubbleScattering, 0.0, 2.5);
  if (activeBubbles > 0.01 && (foam.subsurfaceBubbles > 0.004 || foam.deepBubbleCloud > 0.004)) {
    float effDepth = max(0.15, uBubbleDepth);
    vec3 shallowWaterFilter = exp(-uWaterAbsorption * (0.24 * effDepth));
    vec3 deepWaterFilter    = exp(-uWaterAbsorption * (0.85 * effDepth));

    float stormBubbleLift = mix(1.0, 2.05, smoothstep(0.60, 0.99, uCloudCoverage));
    vec3 underwaterFlux = (skyAmbient * 0.56 * stormBubbleLift + sunColor * (0.38 + 0.62 * effWaveShadow) * 0.30)
      + vec3(0.45, 0.64, 0.90) * uLightningFlash * 0.55;

    vec3 bubLayerBCol = underwaterFlux * shallowWaterFilter * vec3(0.32, 0.60, 0.58);
    vec3 bubLayerCCol = underwaterFlux * deepWaterFilter * vec3(0.13, 0.36, 0.40);

    float optB = 1.0 - exp(-foam.subsurfaceBubbles * 0.92 * activeBubbles);
    float optC = 1.0 - exp(-foam.deepBubbleCloud   * 0.68 * activeBubbles);

    waterBody = mix(waterBody, bubLayerCCol, clamp(optC * 0.42, 0.0, 0.46) * uDebugFlagsB.w);
    waterBody = mix(waterBody, bubLayerBCol, clamp(optB * 0.54, 0.0, 0.58) * uDebugFlagsB.w);
  }

  // 6. Physically-Based Schlick Fresnel Water Reflection (smoothly roughness-attenuated at grazing horizon)
  float envCos = clamp(dot(envN,V),.001,1.);
  float fresnel = mix(fresnelWater(envCos),fresnelWater(clamp(dot(macroN,V),.001,1.)),
                      .10+.28*spread+.16*unresolved+.17*elevated);
  float effFresnel = clamp(mix(fresnel, fresnel * 0.84 + 0.024, waterRoughness * 1.05), 0.02, 0.93);
  effFresnel *= smoothstep(0.0, 0.16, waterDepth) * 0.78 + 0.22;

  waterBody *= 1.-.15*occlusion.x;
  vec3 activeSkyRefl = skyRefl * uDebugFlagsB.z;
  vec3 cleanWaterColor = mix(waterBody, activeSkyRefl, effFresnel * uDebugFlagsB.z);

  // =========================================================================
  // 7. V4.1.1 PHYSICALLY-DRIVEN SUN REFLECTION & DISCRETE SPARKLING MICRO-GLINTS
  // - Sun angular radius + Toksvig roughness GGX base lobe (natural width variation, zero fixed pencil line!)
  // - Dense independent micro-glints clustered on sun-facing wave facets with clear water between glints
  // - Rare intense pinpoint flashes & golden sunset glitter path fanning naturally from horizon to foreground
  // - Kaplanyan-Hill specular AA suppresses sub-pixel shimmer without crushing genuine sparkles
  // =========================================================================
  // The direct term already contains the projected transmittance.
  float directSunBreak = smoothstep(.025,.22,sunVisibility)*smoothstep(0.,.42,uSunIntensity);
  vec3 waterSpecular = vec3(0.0);

  if (uDebugFlagsB.y > 0.5 && uSunDir.y > -0.02 && directSunBreak > 0.005) {
    vec3 H = normalize(uSunDir + V);
    float F_sun = fresnelWater(max(dot(H, V), 0.0));
    float sunAbove = smoothstep(-0.02, 0.032, uSunDir.y);

    // Sun angular radius (~0.5 deg clear -> ~1.0 deg hazy sunset) combined in variance space with Toksvig waterRoughness!
    float sunAngRad = mix(0.0095, 0.019, sunsetWarm) * (0.85 + 0.12 * clamp(uSkyTurbidity * 0.25, 0.0, 1.5));
    // Distant grazing wind-slope floor prevents the GGX lobe from collapsing into a 1px vertical line at the horizon!
    float grazingSlopeFloor = (0.042 + 0.036 * clamp(uWindSpeed / 12.0, 0.15, 1.2)) * smoothstep(25.0, 260.0, vCamDist);
    float baseSpecRough = clamp(
      sqrt(pow(max(waterRoughness * 0.72, grazingSlopeFloor), 2.0) + sunAngRad * sunAngRad + specAAVar * 0.85),
      0.028,
      0.38
    );

    // A) Physical GGX wave-slope specular lobe (varies width naturally with roughness & wind; forms warm golden sunset sheen!)
    float NdotH = max(dot(N, H), 0.0);
    float D_base = distributionGGX(NdotH, baseSpecRough);
    float G_base = geometrySmith(NdotV, max(NdotL, 0.015), baseSpecRough);
    float rawGGX = (D_base * G_base * F_sun) / max(4.0 * NdotV * max(NdotL, 0.065), 0.055);
    // Soft shoulder compression preserves HDR brilliance without flat whiteout clipping
    float specWavelet = rawGGX / (1.0 + rawGGX * 0.14);

    // B) Wave-crest & windward facet clustering modulation (glints cluster naturally on wave slopes, leaving dark water between!)
    float crestCluster = 0.55 + 0.65 * smoothstep(-0.22, 0.45, vCrestHeight / max(0.28, uWaveHeight * 0.72));
    float slopeSunAlign = smoothstep(-0.08, 0.22, dot(macroN, uSunDir));
    float clusterMod = crestCluster * (0.45 + 0.55 * slopeSunAlign);

    // C) Multi-Scale Discrete Micro-Facet Sparkles driven by actual capillary & wind-ripple normals
    vec2 gSurfXZ = vRestXZ;
    vec2 driftG = uWindDir * (uTime * (0.82 + uWindSpeed * 0.13));
    float wNear = 1.0 - smoothstep(14.0, 68.0, vCamDist);
    float wMid  = 1.0 - smoothstep(55.0, 260.0, vCamDist);
    float wFar  = smoothstep(14.0, 70.0, vCamDist) * (1.0 - smoothstep(260.0, 1100.0, vCamDist));

    vec2 cellNear = vec2(1.0, 0.0);
    vec2 cellMid = vec2(1.0, 0.0);
    vec2 cellFar = vec2(1.0, 0.0);
    // The rare-flash terms below mix both near and mid IDs.
    if (wMid > 0.0) {
      cellNear = voronoiGlintCell(gSurfXZ * 7.8 - driftG, 0.95, false);
      cellMid = voronoiGlintCell(FBM_ROT * gSurfXZ * 18.5 + driftG * 1.18, 0.96, false);
    }
    if (wFar > 0.0) {
      cellFar = voronoiGlintCell(FBM_ROT2 * gSurfXZ * 38.0 - driftG * 1.42, 0.96, true);
    }

    float phNear = cellNear.y * 6.28318 + uTime * (2.6 + uWindSpeed * 0.22);
    float phMid  = cellMid.y  * 6.28318 - uTime * (3.5 + uWindSpeed * 0.28);
    float phFar  = cellFar.y  * 6.28318 + uTime * (4.2 + uWindSpeed * 0.30);

    // Facet tilt spreads naturally wider at close range & sunset -> golden path fans out cleanly from horizon to foreground!
    float sunsetSpread = mix(1.0, 1.42, sunsetWarm);
    float tiltAmp = (0.095 + 0.062 * clamp(uWindSpeed / 12.0, 0.18, 1.3)) * (0.58 + 0.42 * micro.localWind) * sunsetSpread;
    vec2 tNear = vec2(cos(phNear), sin(phNear)) * tiltAmp;
    vec2 tMid  = vec2(sin(phMid),  cos(phMid))  * (tiltAmp * 1.16);
    vec2 tFar  = vec2(cos(phFar), -sin(phFar))  * (tiltAmp * 1.24);

    // Tight discrete facet masks so individual pinpoint glints are clearly separated by normal seawater!
    float maskNear = smoothstep(0.42, 0.08, cellNear.x) * wNear;
    float maskMid  = smoothstep(0.44, 0.10, cellMid.x)  * wMid;
    float maskFar  = smoothstep(0.48, 0.12, cellFar.x)  * wFar;

    vec3 nNear = normalize(N + vec3(tNear.x + micro.capillarySlope.x * 0.55, 0.0, tNear.y + micro.capillarySlope.y * 0.55));
    vec3 nMid  = normalize(N + vec3(tMid.x  + micro.capillarySlope.x * 0.72, 0.0, tMid.y  + micro.capillarySlope.y * 0.72));
    vec3 nFar  = normalize(micro.rippleNormal + vec3(tFar.x + micro.capillarySlope.x * 0.35, 0.0, tFar.y + micro.capillarySlope.y * 0.35));

    float glFilter = 1.0 / (1.0 + specAAVar * 4.8 * uSpecularFiltering);
    float rNear = sqrt(0.017 * 0.017 + sunAngRad * sunAngRad * 0.6 + specAAVar * 0.14);
    float rMid  = sqrt(0.016 * 0.016 + sunAngRad * sunAngRad * 0.8 + specAAVar * 0.18);
    float rFar  = sqrt(pow(0.022 + 0.024 * smoothstep(55.0, 420.0, vCamDist), 2.0) + sunAngRad * sunAngRad + specAAVar * 0.24);

    float dNear = distributionGGX(max(dot(nNear, H), 0.0), rNear);
    float dMid  = distributionGGX(max(dot(nMid,  H), 0.0), rMid);
    float dFar  = distributionGGX(max(dot(nFar,  H), 0.0), rFar);

    // Rare intense pinpoint solar-disk flashes (~10% of facets catching exact specular alignment)
    float rareFlashNear = 1.0 + 3.4 * smoothstep(0.88, 0.97, fract(cellNear.y * 23.7 + cellMid.y * 7.3));
    float rareFlashMid  = 1.0 + 4.2 * smoothstep(0.87, 0.96, fract(cellMid.y * 17.3 + cellNear.y * 9.1));

    float sparkleRaw = (
      min(dNear * maskNear * 0.24 * rareFlashNear, 22.0) +
      min(dMid  * maskMid  * 0.22 * rareFlashMid,  28.0) +
      min(dFar  * maskFar  * 0.18,                 16.0)
    ) * glFilter * clusterMod;

    // Soft HDR roll-off keeps individual glints crisp & radiant without over-blooming or washing out surrounding water
    float sparkleSum = sparkleRaw / (1.0 + sparkleRaw * 0.11);

    // Sunset golden-path energy boost: low grazing sun reflects strongly off wave facets via Fresnel!
    float sunsetGlintBoost = mix(1.0, 1.55, sunsetWarm);
    vec3 glintSunColor = mix(sunColor, sunColor * vec3(1.18, 0.94, 0.72), sunsetWarm * 0.55);

    waterSpecular = glintSunColor *
      (specWavelet * mix(0.17, 0.42, sunsetWarm) + sparkleSum * (0.38 + 0.62 * F_sun) * sunsetGlintBoost) *
      sunAbove * directSunBreak * mix(0.32, 1.0, effWaveShadow);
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
    // Thin foam transmits local water colour. Only a dense breaker hides it.
    float body = smoothstep(.05,.92,thickNorm);
    compressedFoam *= mix(.81,1.04,body);
    oceanColor = mix(underFoamWater, compressedFoam, foam.finalAlpha);

    if (uDebugView == 35) {
      gl_FragColor = vec4(compressedFoam * foam.finalAlpha, 1.0);
      return;
    }
  } else if (uDebugView == 35) {
    gl_FragColor = vec4(0.015, 0.022, 0.035, 1.0);
    return;
  }

  // Capillary wash on the water side. Use near-wall flow and existing
  // trapped bubbles, so a sheltered, stationary edge has no white outline.
  vec2 washUv = vRestXZ*.38 + .045*vWorldPos.y;
  vec2 washDx = dFdx(washUv), washDy = dFdy(washUv);
  if (occlusion.x>.035 && uEnableCoastFoam>.5 && uUseLocalCoastFoam>.5 && uDebugFlagsC.y>.5) {
    vec2 uv = worldXZToCoastUv(worldXZ);
    vec4 flow = decodeCoastFlow(textureLod(uCoastFlowImpactTex,uv,0.));
    float wash = smoothstep(.018,.44,flow.b*flow.a + .46*length(flow.xy) + foam.composeDebug.z);
    float d = max(0.,sampleRockSdf(worldXZ,vWorldPos.y));
    vec4 pore = textureGrad(uFoamDetailTex,washUv,washDx,washDy);
    float width = .018 + .087*wash + .064*pore.a;
    float cluster = smoothstep(.18,.74,valueNoise2D(vRestXZ*6.3+vWorldPos.y*1.32));
    float froth = (1.-smoothstep(.0,width,d))*wash*cluster*smoothstep(.14,.62,pore.r+.38*pore.a);
    vec3 film = (.58*skyHorizon+.36*skyZenith+.12*sunColor)*vec3(.78,.89,.92);
    oceanColor = mix(oceanColor,film,clamp(froth*uFoamOpacity*.72,0.,.74)*(1.-foam.finalAlpha));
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
