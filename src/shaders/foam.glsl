// Photorealism V2 (Round 2 Refined) — 4-Tier Multi-Scale Porous Ocean Foam & PBR Material
// Tier 1: Macro Foam (0.3m - 3m) — Crest-Gated Breaking Whitecaps vs Directional Rock/Shore Surf
// Tier 2: Meso Foam (3cm - 30cm) — Domain-Warped Stretched Cellular Web, Ribbons & Seawater Cutouts
// Tier 3: Micro Foam (mm - cm)   — Mipmapped Varied Bubble Clusters, Pinholes & 3D Bubble Relief Normal
// Tier 4: Residual Foam          — Persistent World-Space Ping-Pong RT Advected & Fragmenting Trails

uniform sampler2D uFoamHistoryTex;
uniform sampler2D uFoamDetailTex;
uniform vec2 uFoamFieldOrigin;
uniform float uFoamFieldSize;

uniform float uFoamDensity;
uniform float uFoamBrightness;
uniform float uFoamOpacity;
uniform float uFoamMacroScale;
uniform float uFoamMesoScale;
uniform float uFoamMicroScale;
uniform float uFoamBubbleSize;
uniform float uFoamPorosity;
uniform float uFoamEdgeSharpness;
uniform float uFoamDistortion;
uniform float uFoamFragmentation;
uniform float uFoamNormalStrength;
uniform float uFoamRoughness;
uniform float uWhitecapThreshold;
uniform float uWhitecapIntensity;
uniform float uShoreFoamWidth;
uniform float uShoreFoamIntensity;

struct FoamEvaluation {
  float finalAlpha;       // Porous optical opacity (0..uFoamOpacity) with internal water cutouts!
  float density;          // Local physical thickness (0..1.5: thin bubble film -> thick aerated crest)
  float genMask;          // Instantaneous breaking & surf generation mask (Debug View 1)
  float porosityOut;      // Internal porous hole / cutout visibility (Debug View 3)
  vec3 historyRGB;        // Persistent Ping-Pong RT channels (R=new, G=surf, B=residual) (Debug View 4)
  vec3 foamNormal;        // Independent 3D bubble & foam-ridge normal
  float foamRoughness;    // High diffuse micro-bubble roughness (suppresses mirror water reflection)
  float bubbleSparkle;    // Micro-bubble soap-film rim scatter highlight
};

FoamEvaluation evaluateOceanFoamV2(
  vec2 worldXZ,
  vec3 waterNormal,
  vec3 macroNormal,
  float time,
  float camDist,
  float jacobian,
  float curvature,
  float crestHeight,
  float waterDepth,
  float shoreDist,
  float windSpeed,
  vec2 windDir,
  float foamCoverageParam,
  float waveHeightParam
) {
  FoamEvaluation res;
  res.finalAlpha = 0.0;
  res.density = 0.0;
  res.genMask = 0.0;
  res.porosityOut = 0.0;
  res.historyRGB = vec3(0.0);
  res.foamNormal = waterNormal;
  res.foamRoughness = uFoamRoughness;
  res.bubbleSparkle = 0.0;

  vec2 windPerp = vec2(-windDir.y, windDir.x);
  vec2 domWaveDir = normalize(mix(vec2(0.0, 1.0), windDir, 0.55));
  vec2 wavePerp = vec2(-domWaveDir.y, domWaveDir.x);

  // =========================================================================
  // 1. PERSISTENT PING-PONG WORLD-SPACE FOAM HISTORY (Tier 4 Residual + Advected Lifecycle)
  // =========================================================================
  vec2 histUv = (worldXZ - uFoamFieldOrigin) / uFoamFieldSize;
  vec2 edgeDist = min(histUv, 1.0 - histUv);
  float inSimBox = smoothstep(0.01, 0.08, min(edgeDist.x, edgeDist.y));

  vec3 hist = vec3(0.0);
  if (inSimBox > 0.005) {
    hist = texture2D(uFoamHistoryTex, clamp(histUv, 0.001, 0.999)).rgb * inSimBox;
  }
  res.historyRGB = hist;

  // =========================================================================
  // 2. TIER 1: MACRO FOAM DISTRIBUTION (0.3m - 3m)
  // =========================================================================
  float windFactor = clamp((windSpeed - 3.5) / 16.0, 0.0, 1.35);
  float slopeMag = length(macroNormal.xz);
  float compression = max(0.0, 1.0 - jacobian);

  vec2 macroDrift = windDir * (time * (0.20 + windSpeed * 0.042));
  vec2 macroP = worldXZ * (0.24 * uFoamMacroScale) - macroDrift * 0.14;
  float macroFbm = fbm2D(macroP);
  float macroCluster = fbm2D(macroP * 2.8 + vec2(macroFbm * 1.4, -time * 0.05));

  // --- A) Strictly Crest-Gated Open-Ocean Breaking Whitecaps ---
  // Stretch breaking mask laterally along wave crest tangent so crowns break as elongated ragged ridges, NEVER round pancakes!
  vec2 crestAlignedP = vec2(
    dot(worldXZ, wavePerp) * 0.18 * uFoamMacroScale,
    dot(worldXZ, domWaveDir) * 0.58 * uFoamMacroScale - time * 0.32
  );
  float crestPatch = fbm2D(crestAlignedP);
  float crestTear = ridgedFbm2D(crestAlignedP * 2.6 + vec2(macroFbm * 2.0));

  float crestNorm = crestHeight / max(0.24, waveHeightParam * 0.65);
  // STRICT CREST GATE: zero in troughs, smoothly 1.0 on elevated steep crests!
  float crestGate = smoothstep(0.06, 0.34, crestNorm) * smoothstep(0.04, 0.24, max(0.0, curvature) * 2.2 + slopeMag * 0.85 + compression * 0.55);

  float breakSignal =
    compression * 1.38 +
    max(0.0, curvature) * 2.15 +
    slopeMag * 0.85 +
    max(0.0, crestNorm - 0.12) * 0.62 +
    windFactor * 0.24 +
    (crestPatch - 0.48) * 0.62 +
    (crestTear - 0.45) * 0.34;

  float effThresh = uWhitecapThreshold * 1.18 + 0.08;
  float wcInstant = smoothstep(effThresh, effThresh + 0.38, breakSignal) * crestGate;
  wcInstant *= smoothstep(1.1, 3.0, waterDepth) * uWhitecapIntensity * clamp(foamCoverageParam * 1.25, 0.0, 1.75);

  // Distant analytical whitecap trailing wakes (for waves beyond 160m Ping-Pong box out to horizon)
  vec2 wakeCoord = vec2(
    dot(worldXZ, domWaveDir) * 0.30 - time * 0.42,
    dot(worldXZ, wavePerp) * 0.22 + (macroFbm - 0.5) * 1.6
  );
  float distantWakeGate = smoothstep(0.02, 0.34, crestNorm + 0.08);
  float distantWake = smoothstep(effThresh - 0.06, effThresh + 0.36,
    compression * 1.15 + slopeMag * 0.88 + windFactor * 0.24 + (fbm2D(wakeCoord * 2.0) - 0.42) * 0.65) *
    distantWakeGate * uWhitecapIntensity * smoothstep(6.5, 19.0, windSpeed) * 0.82 * smoothstep(1.8, 4.5, waterDepth);

  // Wind-aligned thin Langmuir streaks (only narrow broken threads in strong wind, never broad gray sheets!)
  vec2 langmuirP = vec2(
    dot(worldXZ, windDir) * 0.045 - time * 0.052,
    dot(worldXZ, windPerp) * 0.42 * uFoamMacroScale + sin(dot(worldXZ, windDir) * 0.11) * 0.95
  );
  float langmuir = smoothstep(0.62, 0.86, ridgedFbm2D(langmuirP * 1.9)) *
    smoothstep(9.5, 21.0, windSpeed) *
    clamp(foamCoverageParam, 0.0, 1.4) *
    uWhitecapIntensity * 0.54 * smoothstep(2.2, 5.5, waterDepth);

  // --- B) Shoreline Swash & Directional Rock Surf ---
  float shoreInstant = 0.0;
  float maxShoreD = 2.45 * uShoreFoamWidth;
  if (shoreDist > -0.6 && waterDepth < maxShoreD) {
    float swashTongue = fbm2D(vec2(worldXZ.x * 0.32 * uFoamMacroScale, waterDepth * 1.1 - time * 0.26));
    float swashFine = fbm2D(vec2(worldXZ.x * 1.15 * uFoamMacroScale + swashTongue, waterDepth * 2.3 - time * 0.40));
    float swashClock = time * 0.78 + sin(worldXZ.x * 0.19) * 1.4 + (swashTongue - 0.5) * 2.4;

    float boreA = fract(swashClock * 0.17 + waterDepth * (0.36 / max(0.35, uShoreFoamWidth)));
    float boreB = fract(swashClock * 0.17 + waterDepth * (0.36 / max(0.35, uShoreFoamWidth)) + 0.52);

    float bandA = smoothstep(0.01, 0.085, boreA) * smoothstep(0.32, 0.06, boreA);
    float bandB = smoothstep(0.01, 0.075, boreB) * smoothstep(0.26, 0.05, boreB);

    float brokenLip = smoothstep(0.42 * uShoreFoamWidth, 0.015, waterDepth) *
      smoothstep(0.18, 0.64, swashTongue * 0.58 + swashFine * 0.52) *
      (0.50 + 0.50 * max(0.0, sin(swashClock)));

    float surfZone = smoothstep(maxShoreD, 0.08, waterDepth);
    float boreFoam = (bandA * 1.15 + bandB * 0.78) * surfZone * smoothstep(0.16, 0.62, swashFine);
    shoreInstant = max(brokenLip * 1.08, boreFoam) * uShoreFoamIntensity * (0.85 + 0.42 * clamp(foamCoverageParam, 0.0, 1.3));
  }

  // Directional Rock-Water Collision, Leeward Split V-Wakes & Crevice Foam
  vec4 rockInter = evaluateRockWaveInteraction(worldXZ, windDir, time, crestHeight, waveHeightParam);
  float rockNoise = fbm2D(worldXZ * 1.45 * uFoamMacroScale - domWaveDir * time * 0.46);
  float rockCollision = rockInter.x * smoothstep(0.14, 0.64, rockNoise) * uShoreFoamIntensity * (1.12 + 0.48 * windFactor) * 1.55;
  float rockWake      = rockInter.y * smoothstep(0.18, 0.68, rockNoise) * uShoreFoamIntensity * (0.98 + 0.45 * windFactor) * 1.42;
  float rockCrevice   = rockInter.z * smoothstep(0.16, 0.62, macroCluster) * uShoreFoamIntensity * 1.22;

  float instantGen = clamp(max(wcInstant, max(shoreInstant, max(rockCollision, rockCrevice))), 0.0, 1.5);
  res.genMask = clamp(instantGen, 0.0, 1.0);

  // Combine Live Generation + Ping-Pong Persistent Lifecycle
  float activeNew   = mix(wcInstant, max(wcInstant * 0.92, hist.r), inSimBox);
  float surfBody    = mix(shoreInstant + rockCollision + rockCrevice, max((shoreInstant + rockCollision + rockCrevice) * 0.82, hist.g), inSimBox);
  float residualRaw = mix(max(distantWake, langmuir), max(hist.b * 0.92, langmuir * 0.85), inSimBox);
  residualRaw = max(residualRaw, rockWake * 0.90);

  float macroPotential = max(max(activeNew, surfBody), residualRaw);
  if (macroPotential < 0.004) {
    return res;
  }

  // =========================================================================
  // 3. TIER 2: MESO FOAM (3cm - 30cm) — Domain-Warped Stretched Cellular Web
  // =========================================================================
  vec2 flowDir = normalize(mix(domWaveDir, windDir, 0.58));
  vec2 flowPerp = vec2(-flowDir.y, flowDir.x);

  // Strong domain warping tears edges into ragged lace & prevents any smooth oval shapes!
  vec2 warpBase = worldXZ * (0.95 * uFoamMesoScale) - flowDir * (time * 0.32);
  vec2 dWarp = vec2(
    fbm2D(warpBase + vec2(3.7, 9.2)) - 0.5,
    fbm2D(FBM_ROT * warpBase + vec2(14.1, 2.8)) - 0.5
  ) * (0.76 * uFoamDistortion);

  // Elongated along flow/crest shear for authentic stretched foam ribbons
  vec2 mesoLocal = vec2(
    dot(worldXZ + dWarp, flowDir) * 0.52,
    dot(worldXZ + dWarp, flowPerp) * 0.84
  ) * uFoamMesoScale;

  vec4 texMesoA = texture2D(uFoamDetailTex, mesoLocal * 0.68 - vec2(time * 0.042, 0.0));
  vec4 texMesoB = texture2D(uFoamDetailTex, FBM_ROT * mesoLocal * 1.52 + vec2(0.0, time * 0.031));

  // Combine Voronoi bubble-wall web (G) + ridged filaments -> [0..1] cellular network field!
  float mesoWeb = texMesoA.g * 0.56 + texMesoB.g * 0.44;
  float mesoRidges = ridgedFbm2D(mesoLocal * 1.85 - vec2(time * 0.10, 0.0));
  float mesoNetwork = clamp(mesoWeb * 0.66 + mesoRidges * 0.42, 0.0, 1.0);

  // =========================================================================
  // 4. TIER 3: MICRO FOAM (mm - cm) — Varied Bubbles, Pinholes & fwidth Antialiasing
  // =========================================================================
  float microScale = (2.75 * uFoamMicroScale) / max(0.35, uFoamBubbleSize);
  vec2 microUvA = (worldXZ + dWarp * 0.32) * microScale - flowDir * (time * 0.15);
  vec2 microUvB = (FBM_ROT2 * (worldXZ - dWarp * 0.20)) * (microScale * 2.25) + flowPerp * (time * 0.08);

  vec4 texMicroA = texture2D(uFoamDetailTex, microUvA);
  vec4 texMicroB = texture2D(uFoamDetailTex, microUvB);

  float closeDetail = 1.0 - smoothstep(16.0, 75.0, camDist);
  float veryClose   = 1.0 - smoothstep(5.0, 24.0, camDist);

  float microBubbles = mix(0.68, texMicroA.r * 0.58 + texMicroB.r * 0.42, closeDetail);
  // Multi-scale ruptured seawater holes (from 20cm meso gaps down to 1cm bubble pores!)
  float mesoHoles  = clamp(texMesoA.b * 0.68 + texMesoB.b * 0.42, 0.0, 1.0);
  float microPores = clamp(texMicroA.b * 0.72 + texMicroB.b * 0.44, 0.0, 1.0) * closeDetail;

  // =========================================================================
  // 5. PROGRESSIVE CELLULAR THRESHOLDING (Guaranteed Lacy Cutouts & Rich Surf!)
  // =========================================================================
  // Progressive cellular thresholding:
  // Instead of subtracting a constant that kills thin surf or leaves thick whitecaps as solid ovals,
  // `macroEnv` controls the opening threshold of `mesoNetwork`!
  // - Low macroEnv (0.15..0.45: rock wake, receding swash, residual): only the brightest web filaments survive -> delicate lacy foam threads & 65% seawater holes!
  // - Medium macroEnv (0.45..0.85: shore bore, rock surf): interconnected porous web with clear internal dark water cutouts!
  // - High macroEnv (0.85..1.35: crashing whitecap core): dense bubbly froth that STILL has torn edges & ruptured bubble holes!
  float activeCore = clamp(max(activeNew * 1.15, surfBody * 1.05), 0.0, 1.35);
  float residualOnly = max(0.0, residualRaw - activeCore * 0.45);

  // Fragmentation breaks residual foam into fine disconnected bubble threads
  float fragThresh = mix(0.32, 0.68, clamp(uFoamFragmentation, 0.0, 1.1));
  float resLace = smoothstep(fragThresh, fragThresh + 0.24, mesoNetwork * 0.74 + texMicroA.g * 0.34);
  float effectiveMacro = clamp((activeCore + residualOnly * resLace * 0.92) * uFoamDensity, 0.0, 1.45);

  // Compute dynamic web threshold driven by effectiveMacro & uFoamPorosity:
  // Even at max effectiveMacro, `minCut` stays >= 0.22 * uFoamPorosity so internal holes ALWAYS puncture the foam!
  float minCut = 0.16 + 0.24 * uFoamPorosity;
  float maxCut = 0.78 + 0.16 * uFoamPorosity;
  float webThreshold = mix(maxCut, minCut, clamp(effectiveMacro * 0.85, 0.0, 1.0));

  // Combine meso cellular web with ruptured hole punctures (never solid white!)
  float cellField = mesoNetwork * 0.78 + microBubbles * 0.32
    - (mesoHoles * 0.44 + microPores * 0.36) * (0.45 + 0.85 * uFoamPorosity) * (1.12 - 0.45 * clamp(effectiveMacro, 0.0, 1.0));

  float fw = clamp(fwidth(cellField) * 1.25, 0.012, 0.18);
  float transitionW = mix(0.28, 0.038, clamp(uFoamEdgeSharpness, 0.0, 1.0)) + fw;
  float webMask = smoothstep(webThreshold - transitionW * 0.35, webThreshold + transitionW * 0.65, cellField);

  // Soft outer fade only where effectiveMacro itself approaches zero
  webMask *= smoothstep(0.03, 0.16, effectiveMacro);

  // Local physical thickness varies wildly inside the foam patch (bright dense ridges + translucent thin bubble film + 0.0 cutouts!)
  float localThickness = clamp(effectiveMacro * webMask * (0.42 + 0.72 * mesoNetwork) * (1.0 - microPores * 0.48), 0.0, 1.45);
  float filmOpacity = mix(0.28 + 0.56 * microBubbles, 0.95 + 0.05 * microBubbles, smoothstep(0.14, 0.88, localThickness));

  float farFade = 1.0 - smoothstep(450.0, 1950.0, camDist) * 0.42;
  res.finalAlpha = clamp(webMask * filmOpacity * uFoamOpacity * farFade, 0.0, 0.96);
  res.density = localThickness;
  res.porosityOut = clamp((1.0 - webMask) * step(0.08, effectiveMacro) + (mesoHoles * 0.5 + microPores * 0.5) * webMask, 0.0, 1.0);

  // =========================================================================
  // 6. INDEPENDENT 3D FOAM NORMAL & HIGH DIFFUSE ROUGHNESS
  // =========================================================================
  if (res.finalAlpha > 0.004) {
    float eps = 0.0035;
    float hC = texMicroA.a * 0.64 + texMesoA.a * 0.36;
    float hX = texture2D(uFoamDetailTex, microUvA + vec2(eps, 0.0)).a * 0.64
             + texture2D(uFoamDetailTex, mesoLocal * 0.68 - vec2(time * 0.042, 0.0) + vec2(eps * 0.5, 0.0)).a * 0.36;
    float hZ = texture2D(uFoamDetailTex, microUvA + vec2(0.0, eps)).a * 0.64
             + texture2D(uFoamDetailTex, mesoLocal * 0.68 - vec2(time * 0.042, 0.0) + vec2(0.0, eps * 0.5)).a * 0.36;

    float bumpGain = uFoamNormalStrength * (0.48 + 0.52 * closeDetail) * (0.42 + 0.58 * clamp(localThickness, 0.0, 1.0));
    vec2 bubbleGrad = vec2(hX - hC, hZ - hC) / eps * (0.019 * bumpGain);
    vec3 bubbleDetailN = normalize(vec3(-bubbleGrad.x, 1.0, -bubbleGrad.y));

    res.foamNormal = blendRNM_YUp(waterNormal, bubbleDetailN);
    res.foamRoughness = clamp(mix(uFoamRoughness * 0.85, uFoamRoughness, clamp(localThickness, 0.0, 1.0)), 0.35, 0.98);
    res.bubbleSparkle = clamp(pow(microBubbles, 2.8) * (0.35 + 0.65 * veryClose) * webMask, 0.0, 1.0);
  }

  return res;
}
