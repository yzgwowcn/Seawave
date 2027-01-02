// Seawave V4.2 — 3-Stage Continuous Lifecycle, Optical Thickness, Single-Weight Global History
// & World-Space Local Coastal Rock Foam Composition.
// Layer A: Surface Foam       — Fresh (0-0.8s thick creamy) -> Mature (0.6-3s lacy web) -> Decaying (2-8s wisps)
// Layer B: Subsurface Bubbles — Entrained milky-aqua near-surface bubble plumes (visible beneath & through lace cutouts!)
// Layer C: Deep Bubble Cloud  — Broad diffused underwater aerated water cloud fading with depth & time
// Opacity uses Beer-Lambert optical thickness: 1 - exp(-uFoamExtinction * thickness)

#ifdef SEAWAVE_DIAGNOSTICS
uniform int uDebugView;
#else
const int uDebugView = 0;
#endif
uniform sampler2D uFoamHistoryTex;
uniform sampler2D uFoamDetailTex;
uniform vec2 uFoamFieldOrigin;
uniform float uFoamFieldSize;

// V4.2 Local Coastal Rock Foam textures & flags
uniform sampler2D uCoastRockFoamTex;
#ifdef SEAWAVE_BACKGROUND
const float uUseLocalCoastFoam = 1.;
const float uEnableCoastFoam = 1.;
#else
uniform float uUseLocalCoastFoam;
uniform float uEnableCoastFoam;
#endif
uniform float uPauseFoamInjection;

uniform float uFoamDensity;
uniform float uFoamThickness;
uniform float uFoamExtinction;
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
uniform float uBubbleConcentration;

struct FoamEvaluation {
  float finalAlpha;        // Beer-Lambert porous optical opacity (0..uFoamOpacity)
  float density;           // Surface bubble density [0..1.5] (Debug View 15)
  float thickness;         // Physical foam thickness field [0..1.85] (Debug View 16)
  float freshness;         // Continuous lifecycle age stage: 1=Fresh, 0.5=Mature, 0=Decaying
  float subsurfaceBubbles; // Layer B: Near-surface entrained bubble layer [0..1.5] (Debug View 17)
  float deepBubbleCloud;   // Layer C: Broad deep diffused underwater bubble cloud [0..1.2]
  float genMask;           // Instantaneous analytical breaking & surf generation mask (Debug View 32)
  float porosityOut;       // Internal porous hole / cutout visibility
  vec3 historyRGB;         // Raw persistent global Ping-Pong RT RGB (unmultiplied by weight w! View 18)
  vec3 foamNormal;         // Combined Thickness-Gradient Soft Mound Normal + 3D Bubble Relief Normal
  float foamRoughness;     // Stage-dependent wet-to-frothy micro-bubble roughness
  float bubbleSparkle;     // Wet soap-film micro-bubble rim scatter highlight
  vec2 foamUvDebug;        // Active micro/meso foam UV coordinate for stretch diagnosis
  vec3 microDetailDebug;   // RGB = (microBubbles, mesoNetwork, poreHoles)
  vec2 histUvOut;          // World-space 160x160m history UV
  float inSimBoxOut;       // Single-applied global simulation weight w [0..1] (View 30)
  vec4 composeDebug;       // (globalHistWeighted, instantSource, localRockFoam, edgeWeight) for View 41
  float localAddOut;       // Added local coastal foam density (View 41 mode 1)
  float webMaskOut;        // Pore/lace web mask (View 41 mode 2)
  float localDiffOut;      // Exact finalAlpha(localOn) - finalAlpha(localOff) on frozen frame (View 41 mode 4)
};

// Deformation-aware 3-axis Triplanar sampler for steep wave walls (zero vertical streaking, C1 smooth across wave crests!)
vec4 sampleFoamTriplanar(
  sampler2D tex,
  vec2 topUv,
  vec3 surfPos,
  vec3 macroN,
  float scale,
  vec2 driftOffset
) {
  vec3 w = pow(abs(macroN), vec3(4.0));
  float wSum = max(w.x + w.y + w.z, 1e-4);
  w /= wSum;
  if (w.y > 0.96) {
    return texture2D(tex, topUv);
  }
  vec4 tY = texture2D(tex, topUv);
  vec4 tX = texture2D(tex, vec2(surfPos.z, surfPos.y) * scale + driftOffset);
  vec4 tZ = texture2D(tex, vec2(surfPos.x, surfPos.y) * scale + driftOffset);
  return tY * w.y + tX * w.x + tZ * w.z;
}

FoamEvaluation evaluateOceanFoamV2(
  vec3 worldPos,
  vec2 restXZ,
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
  res.thickness = 0.0;
  res.freshness = 0.0;
  res.subsurfaceBubbles = 0.0;
  res.deepBubbleCloud = 0.0;
  res.genMask = 0.0;
  res.porosityOut = 0.0;
  res.historyRGB = vec3(0.0);
  res.foamNormal = waterNormal;
  res.foamRoughness = uFoamRoughness;
  res.bubbleSparkle = 0.0;
  res.foamUvDebug = restXZ * 0.5;
  res.microDetailDebug = vec3(0.0);
  res.histUvOut = vec2(0.0);
  res.inSimBoxOut = 0.0;
  res.composeDebug = vec4(0.0);
  res.localAddOut = 0.0;
  res.webMaskOut = 0.0;
  res.localDiffOut = 0.0;

  vec2 worldXZ = worldPos.xz;
  // Lagrangian undeformed surface coordinate q for global 160m history & texture coherence
  vec2 surfXZ = restXZ;
  vec3 surfPos3D = vec3(restXZ.x, worldPos.y, restXZ.y);

  vec2 windPerp = vec2(-windDir.y, windDir.x);
  vec2 domWaveDir = normalize(mix(vec2(0.0, 1.0), windDir, 0.55));
  vec2 wavePerp = vec2(-domWaveDir.y, domWaveDir.x);

  // =========================================================================
  // 1. PERSISTENT GLOBAL PING-PONG STATE (Section 04.1: Single-Weight Fix!)
  // Side & far edges keep smoothstep(0.015, 0.22); shore edge transitions cleanly
  // in meters (2.0..7.0m from Z=+16m) so all 4 coastal rock centers have w = 1.0.
  // Weight w is applied ONLY ONCE in the final blend, never squared on read!
  // =========================================================================
  vec2 histUv = (surfXZ - uFoamFieldOrigin) / uFoamFieldSize;
  float sideFar = min(min(histUv.x, 1.0 - histUv.x), histUv.y);
  float shoreMeters = (1.0 - histUv.y) * uFoamFieldSize;
  float w = smoothstep(0.015, 0.22, sideFar)
          * smoothstep(2.0, 7.0, shoreMeters);
  res.histUvOut = histUv;
  res.inSimBoxOut = w;

  vec4 hist = vec4(0.0);
  if (w > 0.0) {
    hist = texture2D(uFoamHistoryTex, clamp(histUv, 0.001, 0.999));
  }
  res.historyRGB = hist.rgb;

  // =========================================================================
  // 2. MACRO ANALYTICAL GENERATION SOURCES (Disabled when uPauseFoamInjection > 0.5)
  // =========================================================================
  float windFactor = clamp((windSpeed - 3.5) / 16.0, 0.0, 1.35);
  float slopeMag = length(macroNormal.xz);
  float compression = max(0.0, 1.0 - jacobian);

  // Sample V4.2 local world-space coastal rock foam at displaced p = worldXZ (Section 8.3)
  float localEdgeW = 0.0;
  vec4 localFoam = vec4(0.0);
  if (uUseLocalCoastFoam > 0.5 && uEnableCoastFoam > 0.5) {
    vec2 cUv = worldXZToCoastUv(worldXZ);
    if (cUv.x >= 0.0 && cUv.x <= 1.0 && cUv.y >= 0.0 && cUv.y <= 1.0) {
      localEdgeW = coastEdgeFade(worldXZ);
      if (localEdgeW > 0.001) {
        localFoam = texture2D(uCoastRockFoamTex, clamp(cUv, 0.001, 0.999));
      }
    }
  }

  float crestNorm = crestHeight / max(0.26, waveHeightParam * 0.68);
  float crestGate = smoothstep(0.14, 0.44, crestNorm) * smoothstep(0.06, 0.28, max(0.0, curvature) * 2.45 + slopeMag * 0.95 + compression * 0.72);

  // Gate noise only where the original smoothsteps/mixes contribute exactly zero.
  // The wake is absent in all three history blends when w == 1.
  bool inject = uPauseFoamInjection < 0.5;
  bool canBreak = crestGate > 0.0 && waterDepth > 1.1;
  bool canWake = w < 1.0 && crestNorm > 0.14 && waterDepth > 1.8 && windSpeed > 7.0;
  float maxShoreD = 2.45 * uShoreFoamWidth;
  bool canSwash = shoreDist > -2.1 && waterDepth < maxShoreD;

  // The macro pair drives breaking, legacy rock injection and underwater
  // bubbles. Langmuir streaks only affect surface density.
  float macroFbm = 0.0;
  float macroCluster = 0.0;
  if (hist.b > 0.0 || localFoam.b > 0.0 ||
      (inject && (canBreak || canWake || canSwash || uUseLocalCoastFoam < 0.5))) {
    vec2 macroDrift = windDir * (time * (0.20 + windSpeed * 0.042));
    vec2 macroP = worldXZ * (0.24 * uFoamMacroScale) - macroDrift * 0.14;
    macroFbm = fbm2D(macroP);
    macroCluster = fbm2D(macroP * 2.8 + vec2(macroFbm * 1.4, -time * 0.05));
  }

  float liveBreaking = 0.0;
  float distantWake = 0.0;
  float langmuir = 0.0;
  float rockWake = 0.0;

  if (inject) {
    float effThresh = uWhitecapThreshold * 1.32 + 0.20;
    float wcInstant = 0.0;
    if (canBreak) {
      vec2 crestAlignedP = vec2(
        dot(worldXZ, wavePerp) * 0.18 * uFoamMacroScale,
        dot(worldXZ, domWaveDir) * 0.58 * uFoamMacroScale - time * 0.32
      );
      float crestPatch = fbm2D(crestAlignedP);
      float crestTear = ridgedFbm2D(crestAlignedP * 2.6 + vec2(macroFbm * 2.0));

      float patchiness = crestPatch*.58 + crestTear*.24 + macroCluster*.18;
      wcInstant = spillingCrest(crestNorm,compression,curvature,patchiness,
        uWhitecapThreshold,uWhitecapIntensity,foamCoverageParam)*smoothstep(1.1,3.,waterDepth);
    }

    // Analytical distant whitecap wake & wispy foam trails outside the Ping-Pong sim box
    if (canWake) {
      vec2 wakeCoord = vec2(
        dot(worldXZ, domWaveDir) * 0.34 - time * 0.42,
        dot(worldXZ, wavePerp) * 0.26 + (macroFbm - 0.5) * 1.8
      );
      float wakeBreakup = fbm2D(wakeCoord * 2.1) * 0.62 + ridgedFbm2D(wakeCoord * 3.4) * 0.38;
      float distantWakeGate = smoothstep(0.14, 0.48, crestNorm);
      distantWake = smoothstep(effThresh + 0.04, effThresh + 0.46,
        compression * 1.08 + slopeMag * 0.85 + windFactor * 0.22 + (wakeBreakup - 0.48) * 0.78) *
        distantWakeGate * uWhitecapIntensity * smoothstep(7.0, 20.0, windSpeed) * 0.58 * smoothstep(1.8, 4.5, waterDepth);
    }

    // Subtle wind-aligned Langmuir bubble streaks in strong wind
    if (windSpeed > 9.5 && waterDepth > 2.2) {
      vec2 langmuirP = vec2(
        dot(worldXZ, windDir) * 0.045 - time * 0.052,
        dot(worldXZ, windPerp) * 0.42 * uFoamMacroScale + sin(dot(worldXZ, windDir) * 0.11) * 0.95
      );
      langmuir = smoothstep(0.62, 0.86, ridgedFbm2D(langmuirP * 1.9)) *
        smoothstep(9.5, 21.0, windSpeed) *
        clamp(foamCoverageParam, 0.0, 1.4) *
        uWhitecapIntensity * 0.50 * smoothstep(2.2, 5.5, waterDepth);
    }

    // Shoreline swash & surf bores
    float shoreInstant = 0.0;
    if (canSwash) {
      float tongues = fbm2D(vec2(worldXZ.x*.77,worldXZ.y*1.8-time*.31));
      float speed = swashPulse(worldXZ,shoreDist,time,waveHeightParam).y;
      shoreInstant = swashFoam(waterDepth,speed,tongues,uShoreFoamWidth)*uShoreFoamIntensity;
    }

    // Legacy analytic rock source is DISABLED when V4.2 local coastal rock foam is active (Section 8.3)!
    float rockCollision = 0.0;
    float rockCrevice = 0.0;
    if (uUseLocalCoastFoam < 0.5) {
      vec4 rockInter = evaluateRockWaveInteraction(worldXZ, windDir, time, crestHeight, waveHeightParam);
      float rockNoise = fbm2D(worldXZ * 1.45 * uFoamMacroScale - domWaveDir * time * 0.46);
      rockCollision = rockInter.x * smoothstep(0.14, 0.64, rockNoise) * uShoreFoamIntensity * (1.12 + 0.48 * windFactor) * 1.55;
      rockWake      = rockInter.y * smoothstep(0.18, 0.68, rockNoise) * uShoreFoamIntensity * (0.98 + 0.45 * windFactor) * 1.42;
      rockCrevice   = rockInter.z * smoothstep(0.16, 0.62, macroCluster) * uShoreFoamIntensity * 1.22;
    }

    liveBreaking = clamp(max(wcInstant, max(shoreInstant, max(rockCollision, rockCrevice))), 0.0, 1.6);
  }

  res.genMask = clamp(liveBreaking, 0.0, 1.0);

  // =========================================================================
  // 3. COMBINE GLOBAL HISTORY (SINGLE WEIGHT w) + ANALYTICAL FALLBACK + LOCAL COASTAL ROCK FOAM (p)
  // =========================================================================
  float baseSurfDensity = mix(
    max(liveBreaking, max(distantWake, max(langmuir, rockWake))),
    max(hist.r, max(liveBreaking * 0.90, max(langmuir * 0.75, rockWake * 0.85))),
    w
  );

  // Fragment the retreating edge and avoid a persistent contour on very thin water.
  float contact = smoothstep(.003,.068,waterDepth);
  baseSurfDensity *= contact;
  float liveFresh = smoothstep(0.15, 0.88, liveBreaking);
  float freshness = mix(liveFresh, max(hist.g, liveFresh * 0.92), w);

  float baseThickness = mix(
    liveBreaking * 1.10 + distantWake * 0.45,
    max(hist.a * 0.95, liveBreaking * 1.12),
    w
  );

  float rawBubField = mix(
    max(liveBreaking * 1.15, distantWake * 0.95 + rockWake * 0.90),
    max(hist.b, liveBreaking * 0.95),
    w
  );

  // Save pre-local baseline for exact frozen-frame localOn vs localOff diagnostic (View 41 mode 4)
  baseThickness *= contact;
  float baseOnlyDensity = baseSurfDensity;
  float baseOnlyFresh = freshness;
  float baseOnlyThick = baseThickness;

  float localD = clamp(localFoam.r * 1.52, 0.0, 1.0) * localEdgeW;
  // Exact zero-local invariance: when localD == 0, combined equals baseSurfDensity unchanged!
  float localAdd = max(0.0, 1.0 - baseSurfDensity) * localD;
  float combinedSurfDensity = baseSurfDensity + localAdd;

  // Targeted fresh windward near-waterline clarity factor (strictly 0 when localAdd == 0 or foam aged!)
  float localFreshBoost = smoothstep(0.02, 0.42, localAdd) * smoothstep(0.32, 0.86, localFoam.g);

  if (localAdd > 0.0001) {
    float sumW = max(baseSurfDensity + localAdd, 1e-4);
    freshness = (freshness * baseSurfDensity + localFoam.g * localAdd) / sumW;
    baseThickness = min(1.85, baseThickness + localFoam.a * localEdgeW * (1.38 + 0.24 * localFreshBoost));
    rawBubField = min(1.65, rawBubField + localFoam.b * localEdgeW * 1.32);
  }

  baseSurfDensity = combinedSurfDensity;
  res.freshness = clamp(freshness, 0.0, 1.0);
  res.composeDebug = vec4(hist.r * w, liveBreaking, localD, w);
  res.localAddOut = clamp(localAdd, 0.0, 1.0);

  // =========================================================================
  // 4. LAYER B (SUBSURFACE BUBBLES) & LAYER C (DEEP BUBBLE CLOUD)
  // =========================================================================
  vec2 flowDir = normalize(mix(domWaveDir, windDir, 0.58));
  vec2 flowPerp = vec2(-flowDir.y, flowDir.x);

  if (rawBubField > 0.0 && waterDepth > 0.10) {
    float bubTurbulence = fbm2D(worldXZ * 0.85 - flowDir * (time * 0.24) + vec2(macroFbm * 1.9));
    float bubCloudMask  = fbm2D(worldXZ * 0.36 - flowDir * (time * 0.13) + vec2(5.2, 11.4));

    float subSurf = rawBubField * smoothstep(0.30, 0.82, bubTurbulence * 0.64 + macroCluster * 0.36) * uBubbleConcentration;
    float deepCloud = rawBubField * smoothstep(0.28, 0.84, bubCloudMask * 0.70 + macroFbm * 0.30) * uBubbleConcentration * 0.68;
    float bubDepthMask = smoothstep(0.10, 0.58, waterDepth);
    res.subsurfaceBubbles = clamp(subSurf * bubDepthMask, 0.0, 1.4);
    res.deepBubbleCloud   = clamp(deepCloud * smoothstep(0.20, 0.88, waterDepth), 0.0, 1.1);
  }

  if (baseSurfDensity < 0.004 && res.subsurfaceBubbles < 0.004 && uDebugView != 25 && uDebugView != 34 && uDebugView != 41) {
    return res;
  }

  // =========================================================================
  // 5. DEFORMATION-AWARE MULTI-SCALE INTERNAL BUBBLE & LACE STRUCTURE
  // =========================================================================
  vec2 slopeXZ = macroNormal.xz;
  float slopeLen = length(slopeXZ);
  vec2 slopeDir = slopeLen > 0.001 ? (slopeXZ / slopeLen) : domWaveDir;
  float steepWallMix = 1.0 - smoothstep(0.52, 0.95, macroNormal.y);
  vec2 arcSurfXZ = surfXZ + slopeDir * (worldPos.y * 0.58 * steepWallMix);

  vec2 warpBase = arcSurfXZ * (0.95 * uFoamMesoScale) - flowDir * (time * 0.32);
  vec2 dWarp = vec2(
    fbm2D(warpBase + vec2(3.7, 9.2)) - 0.5,
    fbm2D(FBM_ROT * warpBase + vec2(14.1, 2.8)) - 0.5
  ) * (0.72 * uFoamDistortion);

  float stretch = mix(0.76, 0.50, 1.0 - res.freshness);
  vec2 mesoLocal = vec2(
    dot(arcSurfXZ + dWarp, flowDir) * stretch,
    dot(arcSurfXZ + dWarp, flowPerp) * 0.88
  ) * uFoamMesoScale;

  vec3 warpedSurf3D = surfPos3D + vec3(dWarp.x, 0.0, dWarp.y) * 0.45;
  vec2 mesoUvA = mesoLocal * 0.68 - vec2(time * 0.042, 0.0);
  vec2 mesoUvB = FBM_ROT * mesoLocal * 1.52 + vec2(0.0, time * 0.031);

  vec4 texMesoA = sampleFoamTriplanar(uFoamDetailTex, mesoUvA, warpedSurf3D, macroNormal, 0.58 * uFoamMesoScale, vec2(-time * 0.042, 0.0));
  vec4 texMesoB = sampleFoamTriplanar(uFoamDetailTex, mesoUvB, warpedSurf3D, macroNormal, 1.28 * uFoamMesoScale, vec2(0.0, time * 0.031));

  float mesoWeb = texMesoA.g * 0.56 + texMesoB.g * 0.44;
  float mesoRidges = ridgedFbm2D(mesoLocal * 1.85 - vec2(time * 0.10, 0.0));
  float mesoNetwork = clamp(mesoWeb * 0.64 + mesoRidges * 0.42, 0.0, 1.0);

  float microScale = (2.75 * uFoamMicroScale) / max(0.35, uFoamBubbleSize);
  vec2 microUvA = (arcSurfXZ + dWarp * 0.30) * microScale - flowDir * (time * 0.15);
  vec2 microUvB = (FBM_ROT2 * (arcSurfXZ - dWarp * 0.18)) * (microScale * 2.25) + flowPerp * (time * 0.08);

  vec4 texMicroA = sampleFoamTriplanar(uFoamDetailTex, microUvA, warpedSurf3D, macroNormal, microScale, -flowDir * (time * 0.15));
  vec4 texMicroB = sampleFoamTriplanar(uFoamDetailTex, microUvB, surfPos3D, macroNormal, microScale * 2.15, flowPerp * (time * 0.08));

  float closeDetail = 1.0 - smoothstep(16.0, 68.0, camDist);
  float veryClose   = 1.0 - smoothstep(6.0, 26.0, camDist);
  float farFactor   = smoothstep(20.0, 100.0, camDist);

  // Close detail fully replaces the far lace/holes at <=16m, before
  // distStreakMod begins blending at 20m. Streaks remain active everywhere.
  float farLace = 0.0;
  float farHoles = 0.0;
  if (camDist > 16.0) {
    farLace = ridgedFbm2D(mesoLocal * 0.55 - vec2(time * 0.06, 0.0)) * 0.58
                  + fbm2D(mesoLocal * 1.05 + vec2(3.1, -time * 0.05)) * 0.42;
    farHoles = smoothstep(0.30, 0.78, fbm2D(mesoLocal * 0.68 + vec2(9.4, 3.7)));
  }
  float farStreaks = fbm2D(vec2(dot(arcSurfXZ, domWaveDir) * 0.42 - time * 0.14, dot(arcSurfXZ, wavePerp) * 0.16));

  float microBubbles = mix(0.46 + 0.42 * farLace, texMicroA.r * 0.58 + texMicroB.r * 0.42, closeDetail);
  float mesoHoles  = mix(farHoles * 0.82, clamp(texMesoA.b * 0.68 + texMesoB.b * 0.42, 0.0, 1.0), closeDetail);
  float microPores = clamp(texMicroA.b * 0.72 + texMicroB.b * 0.44, 0.0, 1.0) * closeDetail;
  float blendedNetwork = mix(farLace, mesoNetwork, 0.35 + 0.65 * closeDetail);

  vec3 tw = pow(abs(macroNormal), vec3(4.0));
  tw /= max(tw.x + tw.y + tw.z, 1e-4);
  res.foamUvDebug = mesoLocal * tw.y + vec2(surfPos3D.z, surfPos3D.y) * (0.85 * tw.x) + vec2(surfPos3D.x, surfPos3D.y) * (0.85 * tw.z);
  res.microDetailDebug = vec3(microBubbles, blendedNetwork, clamp(mesoHoles * 0.5 + microPores * 0.5, 0.0, 1.0));

  float freshStage  = smoothstep(0.45, 0.90, res.freshness);
  float decayStage  = 1.0 - smoothstep(0.03, 0.36, res.freshness);

  // Surgical V4.2.1 local fresh windward clarity: reduce pore over-cutout ONLY when localFreshBoost > 0
  float stagePorosity = clamp(
    uFoamPorosity * mix(1.0, 0.58, freshStage) * (1.0 - 0.30 * localFreshBoost) +
    decayStage * 0.24 * uFoamFragmentation +
    farFactor * 0.14,
    0.12,
    1.18
  );
  float effectiveMacro = clamp(baseSurfDensity * uFoamDensity, 0.0, 1.50);

  float minCut = 0.22 + 0.25 * stagePorosity;
  float maxCut = 0.74 + 0.16 * stagePorosity;
  // Let individual strands survive on a thin receding wash. Fade to the
  // normal threshold in deeper water to preserve open water between crests.
  float swashCut = (1.-smoothstep(.12,.55,waterDepth))*smoothstep(-2.4,-1.2,shoreDist)
                 * (.14+.12*farStreaks)*(1.-.64*windFactor);
  float webThreshold = mix(maxCut, minCut, clamp(effectiveMacro * 0.86, 0.0, 1.0))-swashCut;

  float holeStrength = (0.48 + 0.86 * stagePorosity) * (1.14 - 0.46 * clamp(effectiveMacro * (0.72 + 0.28 * freshStage), 0.0, 1.0));
  float cellField = blendedNetwork * 0.76 + microBubbles * 0.34 - (mesoHoles * 0.48 + microPores * 0.36) * holeStrength;

  float fw = clamp(fwidth(cellField) * 1.25, 0.014, 0.18);
  float softEdge = mix(0.24, 0.068, clamp(uFoamEdgeSharpness, 0.0, 1.0)) + fw + farFactor * 0.12;
  float webMask = smoothstep(webThreshold - softEdge * 0.45, webThreshold + softEdge * 0.65, cellField);
  float streakFactor = mix(0.58 + 0.72 * farStreaks, 0.96, localFreshBoost * 0.62);
  float outerFeather = smoothstep(0.035, 0.32 + farFactor * 0.22, effectiveMacro * streakFactor);
  webMask *= outerFeather;
  // A low-opacity film on the downstream side survives loss of dense white cells.
  float veil = smoothstep(.22,.69,cellField)*smoothstep(.08,.64,effectiveMacro)
             * mix(.21,.47,farStreaks)*smoothstep(.0,.45,waterDepth);
  // Old foam opens into elongated streaks instead of solidifying again.
  float wakeFlow = smoothstep(9.,19.,windSpeed)*smoothstep(2.,5.,waterDepth)
                 * smoothstep(.32,.71,farStreaks)*(1.-freshStage);
  webMask = max(webMask,veil*(1.+wakeFlow));

  // =========================================================================
  // 6. PHYSICAL FOAM THICKNESS FIELD & BEER-LAMBERT OPTICAL OPACITY
  // =========================================================================
  float ridgeProfile = clamp((cellField - (webThreshold - softEdge * 0.30)) / max(0.24, 1.0 - webThreshold), 0.0, 1.25);
  float stageThickScale = mix(0.90, 1.42, freshStage) * mix(1.0, 0.54, decayStage);
  float rawThickBase = max(baseThickness * 0.72, effectiveMacro * 0.64) + localAdd * localFreshBoost * 0.22;
  float distStreakMod = mix(1.0, 0.42 + 0.85 * farStreaks * (0.55 + 0.45 * farLace), farFactor);
  float localThickness = clamp(
    rawThickBase *
    webMask *
    (0.42 + 0.84 * ridgeProfile) *
    (0.76 + 0.24 * microBubbles) *
    (1.0 - microPores * 0.36) *
    stageThickScale *
    distStreakMod *
    uFoamThickness,
    0.0,
    1.85
  );

  float beerOpacity = 1.0 - exp(-uFoamExtinction * localThickness);
  float farFade = 1.0 - smoothstep(44.0, 270.0, camDist) * 0.69;

  res.finalAlpha = clamp(beerOpacity * uFoamOpacity * farFade, 0.0, 0.96);
  res.webMaskOut = clamp(webMask, 0.0, 1.0);
  res.density = clamp(effectiveMacro * webMask * (0.48 + 0.62 * microBubbles), 0.0, 1.5);
  res.thickness = localThickness;
  res.porosityOut = clamp((1.0 - webMask) * step(0.06, effectiveMacro) + (mesoHoles * 0.5 + microPores * 0.5) * webMask, 0.0, 1.0);

  // Exact frozen-frame localOn vs localOff delta for View 41 diagnostic sub-mode 4 (zero runtime cost outside View 41!)
  if (uDebugView == 41 && localAdd > 0.0001) {
    float bFreshS = smoothstep(0.45, 0.90, clamp(baseOnlyFresh, 0.0, 1.0));
    float bDecayS = 1.0 - smoothstep(0.03, 0.36, clamp(baseOnlyFresh, 0.0, 1.0));
    float bPor = clamp(uFoamPorosity * mix(1.0, 0.58, bFreshS) + bDecayS * 0.24 * uFoamFragmentation + farFactor * 0.14, 0.12, 1.18);
    float bMacro = clamp(baseOnlyDensity * uFoamDensity, 0.0, 1.50);
    float bMinC = 0.22 + 0.25 * bPor;
    float bMaxC = 0.74 + 0.16 * bPor;
    float bWebTh = mix(bMaxC, bMinC, clamp(bMacro * 0.86, 0.0, 1.0))-swashCut;
    float bHoleS = (0.48 + 0.86 * bPor) * (1.14 - 0.46 * clamp(bMacro * (0.72 + 0.28 * bFreshS), 0.0, 1.0));
    float bCell = blendedNetwork * 0.76 + microBubbles * 0.34 - (mesoHoles * 0.48 + microPores * 0.36) * bHoleS;
    float bWebM = smoothstep(bWebTh - softEdge * 0.45, bWebTh + softEdge * 0.65, bCell) *
      smoothstep(0.035, 0.32 + farFactor * 0.22, bMacro * (0.58 + 0.72 * farStreaks));
    bWebM = max(bWebM,smoothstep(.22,.69,bCell)*smoothstep(.08,.64,bMacro)
           * mix(.21,.47,farStreaks)*smoothstep(.0,.45,waterDepth)*(1.+wakeFlow));
    float bRidge = clamp((bCell - (bWebTh - softEdge * 0.30)) / max(0.24, 1.0 - bWebTh), 0.0, 1.25);
    float bStageT = mix(0.90, 1.42, bFreshS) * mix(1.0, 0.54, bDecayS);
    float bThick = clamp(
      max(baseOnlyThick * 0.72, bMacro * 0.64) * bWebM * (0.42 + 0.84 * bRidge) *
      (0.76 + 0.24 * microBubbles) * (1.0 - microPores * 0.36) * bStageT * distStreakMod * uFoamThickness,
      0.0, 1.85
    );
    float bAlpha = clamp((1.0 - exp(-uFoamExtinction * bThick)) * uFoamOpacity * farFade, 0.0, 0.96);
    res.localDiffOut = clamp(res.finalAlpha - bAlpha, 0.0, 1.0);
  }

  // =========================================================================
  // 7. COMBINED THICKNESS-GRADIENT MOUND NORMAL + 3D MICRO-BUBBLE NORMAL
  // =========================================================================
  if (res.finalAlpha > 0.004) {
    vec2 thickGradScreen = vec2(dFdx(localThickness), dFdy(localThickness));
    float moundGain = 0.26 * uFoamNormalStrength * (0.55 + 0.65 * freshStage);
    vec2 moundSlope = clamp(thickGradScreen * (8.5 * moundGain), vec2(-0.55), vec2(0.55));

    float eps = 0.0035;
    float hC = texMicroA.a * 0.64 + texMesoA.a * 0.36;
    float hX = sampleFoamTriplanar(uFoamDetailTex, microUvA + vec2(eps, 0.0), warpedSurf3D + vec3(eps / microScale, 0.0, 0.0), macroNormal, microScale, -flowDir * (time * 0.15)).a * 0.64
             + sampleFoamTriplanar(uFoamDetailTex, mesoUvA + vec2(eps * 0.5, 0.0), warpedSurf3D + vec3(eps * 0.5, 0.0, 0.0), macroNormal, 0.58 * uFoamMesoScale, vec2(-time * 0.042, 0.0)).a * 0.36;
    float hZ = sampleFoamTriplanar(uFoamDetailTex, microUvA + vec2(0.0, eps), warpedSurf3D + vec3(0.0, eps / microScale, eps / microScale), macroNormal, microScale, -flowDir * (time * 0.15)).a * 0.64
             + sampleFoamTriplanar(uFoamDetailTex, mesoUvA + vec2(0.0, eps * 0.5), warpedSurf3D + vec3(0.0, eps * 0.5, eps * 0.5), macroNormal, 0.58 * uFoamMesoScale, vec2(-time * 0.042, 0.0)).a * 0.36;

    float bumpGain = uFoamNormalStrength * (0.48 + 0.52 * closeDetail) * (0.38 + 0.62 * clamp(localThickness, 0.0, 1.0));
    vec2 bubbleSlope = (vec2(hX - hC, hZ - hC) / eps) * (0.019 * bumpGain);

    vec2 totalFoamSlope = moundSlope + bubbleSlope;
    vec3 foamReliefN = normalize(vec3(-totalFoamSlope.x, 1.0, -totalFoamSlope.y));

    res.foamNormal = blendRNM_YUp(waterNormal, foamReliefN);
    float stageRough = mix(uFoamRoughness * 0.72, min(0.96, uFoamRoughness * 1.08), clamp(localThickness * 0.8 + freshStage * 0.35, 0.0, 1.0));
    res.foamRoughness = clamp(stageRough, 0.34, 0.98);
    res.bubbleSparkle = clamp(pow(microBubbles, 2.6) * (0.35 + 0.65 * veryClose) * webMask * (0.6 + 0.5 * (1.0 - freshStage)), 0.0, 1.0);
  }

  return res;
}
