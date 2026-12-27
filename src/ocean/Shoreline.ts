import * as THREE from 'three';
import shadowGlsl from '../shaders/duneShadow.glsl';
import { SwashMemory } from './SwashMemory';
import { DunePlants } from './DunePlants';
import noiseGlsl from '../shaders/noise.glsl';
import cloudMapGlsl from '../shaders/cloudMap.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import coastSdfGlsl from '../shaders/coastSdf.glsl';
import {
  EnvironmentState,
  QualityTier,
  computeSunDirection,
  kelvinToTint,
} from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import { FOAM_FIELD_ORIGIN, FOAM_FIELD_SIZE } from './FoamSystem';
import {
  BEACH_MESH_CONFIG,
  beachElevation,
  COASTAL_ROCKS,
  COAST_BOUNDS,
  CoastalRockDef,
  getCoastlineZCPU,
  getSeabedHeightCPU,
} from './CoastLayout';
import {
  RockWorldMeshData,
  buildAllCoastalRockMeshes,
} from './RockGeometry';
import { CoastOutputs } from './CoastalInteraction';

export { COASTAL_ROCKS, getCoastlineZCPU, getSeabedHeightCPU };
export type { CoastalRockDef };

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

  void main() {
    vec2 warp = vec2(
      pNoise(vUv + vec2(0.11, 0.37), 5.0) - 0.5,
      pNoise(vUv + vec2(0.63, 0.21), 5.0) - 0.5
    ) * 0.11;
    vec2 warpFine = vec2(
      pNoise(vUv + vec2(0.41, 0.77), 16.0) - 0.5,
      pNoise(vUv + vec2(0.83, 0.19), 16.0) - 0.5
    ) * 0.032;

    vec2 wUv = vUv + warp + warpFine;

    float g0 = pNoise(vUv + warp * 0.4, 12.0);
    float g1 = pNoise(vUv + warpFine, 28.0);
    float g2 = pNoise(vUv, 64.0);
    float g3 = pNoise(vUv + vec2(0.37, 0.19), 128.0);
    float finePits = 1.0 - smoothstep(0.05, 0.24, pNoise(vUv + warpFine * 0.8, 44.0));
    float grain = clamp(g0 * 0.22 + g1 * 0.30 + g2 * 0.28 + g3 * 0.20 - finePits * 0.16, 0.0, 1.0);

    // V4.2.1: Replace scalar-noise iso-contours (which form artificial closed loops!)
    // with open-ended continuous bedding seams + cross-cutting angular fracture joints!
    float strataCoord = vUv.y * 6.0 + warp.y * 3.6 + (g0 - 0.5) * 0.55;
    float strataPhase = fract(strataCoord);
    float strataSeam = (1.0 - smoothstep(0.0, 0.085, abs(strataPhase - 0.5)))
                     * smoothstep(0.28, 0.72, pNoise(vUv + vec2(0.19, 0.53), 5.0));

    // Periodic integer-slope fracture lines so periodic tiling stays 100% seamless while never forming loops
    float jCoordA = fract(vUv.x * 3.0 + vUv.y * 1.0 + warp.x * 2.2 + warpFine.y * 1.5);
    float jCoordB = fract(vUv.x * 2.0 - vUv.y * 3.0 + warp.y * 1.8 - warpFine.x * 1.6);
    float jointA = (1.0 - smoothstep(0.0, 0.048, abs(jCoordA - 0.5)))
                 * smoothstep(0.42, 0.78, pNoise(vUv + vec2(0.22, 0.61), 6.0));
    float jointB = (1.0 - smoothstep(0.0, 0.042, abs(jCoordB - 0.5)))
                 * smoothstep(0.48, 0.82, pNoise(vUv + vec2(0.71, 0.14), 7.0));
    float cracks = clamp(strataSeam * 0.68 + jointA * 0.85 + jointB * 0.58, 0.0, 1.0);

    // Stepped asymmetrical sedimentary/basalt bedding profile
    float strataStep = pow(0.5 + 0.5 * sin(strataCoord * 6.2831853 + 0.4 * sin(strataCoord * 12.56637)), 1.35);
    float strataB = pNoise(vec2(vUv.x * 2.0, vUv.y * 12.0 + warp.y * 4.2), 12.0);
    float strata = clamp(strataStep * 0.60 + strataB * 0.40, 0.0, 1.0);

    float broadShelf = pNoise(wUv, 7.0);
    float heightField = clamp(
      broadShelf * 0.36 +
      grain * 0.42 +
      strata * 0.20 -
      cracks * 0.32,
      0.0,
      1.0
    );

    gl_FragColor = vec4(grain, cracks, strata, heightField);
  }
`;

const COAST_VERT = /* glsl */ `
  attribute float aCavityAO;
  attribute float aBedding;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vCavityAO;
  varying float vBedding;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vCavityAO = aCavityAO;
    vBedding = aBedding;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Wet beach sand shader with dynamic swash wetness (retains global uFoamHistoryTex.a channel!)
const BEACH_FRAG = /* glsl */ `
  ${shadowGlsl}
  ${noiseGlsl}
  ${lightingGlsl}
  ${cloudMapGlsl}
  uniform sampler2D uCloudMap;
  uniform float uCloudBase;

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
  uniform sampler2D uSwash;
  uniform vec4 uSwashRegion;
  uniform float uUseSwash;
  uniform sampler2D uCover;
  uniform sampler2D uFoamHistoryTex;
  uniform vec2 uFoamFieldOrigin;
  uniform float uFoamFieldSize;
  uniform int uDebugView;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    if (uDebugView == 37) {
      // Beach/seabed reference grid in Real Waterline & Rock Base Profile view
      vec2 g = abs(fract(vWorldPos.xz) - 0.5);
      float line = smoothstep(0.45, 0.49, max(g.x, g.y));
      vec3 col = mix(vec3(0.45, 0.25, 0.08), vec3(0.95, 0.55, 0.15), line);
      gl_FragColor = vec4(col, 1.0);
      return;
    }

    vec3 V = normalize(uCameraPos - vWorldPos);
    vec2 xz = vWorldPos.xz;

    float grain1 = fbm2D(xz * 3.8);
    float grain2 = valueNoise2D(xz * 26.0);
    vec3 nd = gradNoise2DDeriv(xz * 14.0);
    vec3 N = normalize(vWorldNormal + vec3(nd.y * 0.055, 0.0, nd.z * 0.055));

    vec2 histUv = (xz - uFoamFieldOrigin) / uFoamFieldSize;
    float washMem = texture2D(uFoamHistoryTex, clamp(histUv, 0.001, 0.999)).a;
    float swashWave = (sin(uTime * 0.78 + sin(xz.x * 0.19) * 1.4) * 0.5 + 0.5) * 0.16;
    // Break up the retreating film along the beach while preserving a
    // continuous gradient through the wet-to-dry transition.
    float channels = valueNoise2D(vec2(xz.x*1.3,xz.y*3.6));
    float tide = vWorldPos.y + (channels-.5)*.115 + (grain1-.5)*.076;
    float wash = 1. - smoothstep(.0,.41+swashWave+washMem*.14,tide);


    vec2 q=(xz-uSwashRegion.xy)/uSwashRegion.zw;
    vec2 edge=min(q,1.-q)*uSwashRegion.zw;
    float weight=uUseSwash*smoothstep(0.,1.6,edge.x)*smoothstep(0.,.27,edge.y);
    // Continue the dry side beyond the memory band, never re-introduce a synthetic rim.
    float legacy=1.-uUseSwash*smoothstep(0.,1.6,edge.x)*smoothstep(4.,4.4,xz.y);
    float wetness=max(wash*legacy,uRainIntensity*.90);
    vec4 memory=texture2D(uSwash,clamp(q,0.,1.));
    float moisture=clamp((memory.g+memory.a/255.)*(.94+.12*channels),0.,1.);
    wetness=mix(wetness,max(smoothstep(0.,.92,moisture),uRainIntensity*.90),weight);
    if(uDebugView==49){
      vec3 trace=vec3(.24,.105,.046)*moisture + vec3(.04,.74,.27)*memory.r;
      gl_FragColor=vec4(mix(trace,vec3(.025,.23,.73),memory.b)*weight,1.);
      return;
    }

    vec3 drySand = mix(vec3(0.118, 0.104, 0.084), vec3(0.178, 0.158, 0.124), grain1 * 0.68 + grain2 * 0.32);
    float dune = smoothstep(.18,.85,vWorldPos.y);
    float ripple = sin(xz.y*45.+xz.x*13.+grain1*21.+2.*sin(xz.x*3.7));
    float footprint = max(length(dFdx(xz)),length(dFdy(xz)));
    float grit = mix(valueNoise2D(xz*245.),.5,smoothstep(.001,.009,footprint));
    ripple *= 1.-smoothstep(.03,.095,footprint);
    drySand = mix(drySand, vec3(.56,.405,.249)*(.65+.56*grain1+.21*(grit-.5)+.052*ripple), dune);
    vec3 wetSand = drySand * vec3(0.34, 0.36, 0.38);
    vec3 albedo = mix(drySand, wetSand, wetness);

    float sunVis = cloudSunVisibility(uCloudMap,vWorldPos.xz,uSunDir,uCloudBase,uCloudCoverage,uCloudDensity);
    if(uDebugView==50) {
      gl_FragColor=vec4(vec3(sunVis*smoothstep(-.00465,.00465,uSunDir.y)),1.);
      return;
    }
    vec3 sunCol = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * sunVis * uColorTempTint;

    vec3 skyAmbient = computeSkyRadiance(
      vec3(0.0, 0.5, -0.86),
      uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );

    float NdotL = max(dot(N, uSunDir), 0.0);
    float NdotV = max(dot(N, V), 0.001);

    skyAmbient += vec3(.018,.024,.031)*(1.-smoothstep(-.19,.02,uSunDir.y));
    vec3 color = albedo * (skyAmbient * 0.65 + sunCol * NdotL * 0.72 + vec3(0.6, 0.75, 1.0) * uLightningFlash * 0.35);

    if(xz.y>9. && abs(xz.x)<24. && xz.y<28.) {
      vec2 uv=(xz-vec2(-24.,8.))/vec2(48.,20.);
      vec2 cover=texture2D(uCover,uv).rg;
      vec2 ray=uSunDir.xz/max(.24,uSunDir.y)/vec2(48.,20.);
      float blocked=0.;
      for(int i=1;i<=6;i++){
        float h=float(i)*.15;
        vec2 occ=texture2D(uCover,uv+ray*h).rg;
        blocked=max(blocked,max(occ.r*(1.-smoothstep(.1,.62,h)),occ.g*(1.-smoothstep(.45,1.,h))));
      }
      float plantShade=duneShadow(vWorldPos,.012);
      float shade=clamp((uCast>.5 ? .84*plantShade+.13*blocked:.74*blocked),0.,.91);
      color=albedo*(skyAmbient*.65+sunCol*NdotL*.72*(1.-shade)+vec3(.6,.75,1.)*uLightningFlash*.35);
      color*=1.-.63*min(1.,cover.r+cover.g);
    }
    if (wetness > 0.001) {
      vec3 R = reflect(-V, N);
      R.y = max(R.y, 0.02);
      vec3 skyRefl = computeSkyRadiance(
        normalize(R), uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
        uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
      );
      skyRefl = cloudySky(uCloudMap,R,skyRefl,4.);
      float film = wetness * mix(.38,.87,wash*wash*legacy) * (.76+.38*channels);
      float sheen = memory.r*(.34+.34*channels)+max(.15*wetness,uRainIntensity*.34*(.76+.38*channels));
      film=mix(film,clamp(sheen,0.,.90),weight);
      float F = fresnelWater(NdotV) * film;
      color = mix(color, skyRefl, F);

      vec3 H = normalize(uSunDir + V);
      float rough = mix(.48,.135,film);
      float spec = distributionGGX(max(dot(N, H), 0.0), rough) * F * 0.12;
      color += sunCol * min(spec, mix(2.4,.14+1.24*memory.r,weight));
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
 * Seawave V4.2 — Triplanar PBR Coastal Rock Material Shader:
 * - True world-space waterline from uCoastSurfaceTex (eta) & splash reach/drying memory from uCoastWetMemoryTex
 * - Water-side normal offset prevents reading zeroed rock-interior pixels
 * - Independent rain wetness floor vs wave-wash glossy film
 * - Calibrated storm ambient/ocean bounce keeps rock faults & wet edges legible without black-lift
 * - Supports Debug Views 37 (Waterline & Base Profile) & 42 (Wetness Memory & Rain Separation)
 */
const ROCK_FRAG = /* glsl */ `
  ${noiseGlsl}
  ${lightingGlsl}
  ${cloudMapGlsl}
  uniform sampler2D uCloudMap;
  uniform float uCloudBase;
  ${coastSdfGlsl}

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
  uniform sampler2D uFoamDetailTex;
  uniform sampler2D uCoastSurfaceTex;
  uniform sampler2D uCoastWetMemoryTex;
  uniform float uEnableCoastWetness;
  uniform int uDebugView;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vCavityAO;
  varying float vBedding;

  vec4 sampleRockTriplanar(vec3 p, vec3 n, float scale) {
    vec3 w = pow(abs(n), vec3(4.5));
    w /= max(w.x + w.y + w.z, 1e-4);
    vec4 tx = texture2D(uRockDetailTex, p.zy * scale);
    vec4 ty = texture2D(uRockDetailTex, p.xz * scale);
    vec4 tz = texture2D(uRockDetailTex, p.xy * scale);
    return tx * w.x + ty * w.y + tz * w.z;
  }

  vec3 sampleRockTriplanarNormal(vec3 p, vec3 geomN, float scale, float bumpStrength) {
    vec3 w = pow(abs(geomN), vec3(4.5));
    w /= max(w.x + w.y + w.z, 1e-4);
    float eps = 0.004;

    float hx0 = texture2D(uRockDetailTex, p.zy * scale).a;
    float hxz = texture2D(uRockDetailTex, p.zy * scale + vec2(eps, 0.0)).a;
    float hxy = texture2D(uRockDetailTex, p.zy * scale + vec2(0.0, eps)).a;
    vec3 gx = vec3(0.0, (hxy - hx0) / eps, (hxz - hx0) / eps);

    float hy0 = texture2D(uRockDetailTex, p.xz * scale).a;
    float hyx = texture2D(uRockDetailTex, p.xz * scale + vec2(eps, 0.0)).a;
    float hyz = texture2D(uRockDetailTex, p.xz * scale + vec2(0.0, eps)).a;
    vec3 gy = vec3((hyx - hy0) / eps, 0.0, (hyz - hy0) / eps);

    float hz0 = texture2D(uRockDetailTex, p.xy * scale).a;
    float hzx = texture2D(uRockDetailTex, p.xy * scale + vec2(eps, 0.0)).a;
    float hzy = texture2D(uRockDetailTex, p.xy * scale + vec2(0.0, eps)).a;
    vec3 gz = vec3((hzx - hz0) / eps, (hzy - hz0) / eps, 0.0);

    vec3 surfGrad = (gx * w.x + gy * w.y + gz * w.z) * (0.014 * bumpStrength);
    surfGrad -= geomN * dot(surfGrad, geomN);
    return normalize(geomN - surfGrad);
  }

  void main() {
    vec3 V = normalize(uCameraPos - vWorldPos);
    vec3 geomN = normalize(vWorldNormal);
    // Keep broad planes crisp and blend the bevels at steep changes of slope.
    vec3 facet = normalize(cross(dFdx(vWorldPos),dFdy(vWorldPos)));
    float flatness = smoothstep(0.52,0.96,dot(facet,geomN));
    geomN = normalize(mix(geomN,facet,0.36*flatness));

    // Offset horizontally ~0.10m outward along rock wall normal to fetch valid water-side eta & wetness memory!
    vec2 outXZ = geomN.xz;
    float outLen = length(outXZ);
    vec2 waterProbeXZ = vWorldPos.xz + (outLen > 0.08 ? (outXZ / outLen) * 0.10 : vec2(0.0));
    vec2 coastUv = clamp(worldXZToCoastUv(waterProbeXZ), 0.001, 0.999);
    float inCoast = coastDomainMask(waterProbeXZ);

    vec4 surfRaw = decodeCoastSurface(texture2D(uCoastSurfaceTex, coastUv));
    // A single wet-memory column stretches up steep walls. Reconstruct the
    // retreating film across a small physical footprint, keeping live eta sharp.
    vec2 footprint = vec2(0.075 * (1.0 - abs(geomN.y))) / uCoastBoundsSize;
    vec4 wetRaw = decodeCoastWet(
        texture2D(uCoastWetMemoryTex, coastUv) * 0.36
      + texture2D(uCoastWetMemoryTex, coastUv + footprint) * 0.16
      + texture2D(uCoastWetMemoryTex, coastUv - footprint) * 0.16
      + texture2D(uCoastWetMemoryTex, coastUv + vec2(footprint.x, -footprint.y)) * 0.16
      + texture2D(uCoastWetMemoryTex, coastUv + vec2(-footprint.x, footprint.y)) * 0.16
    );

    float liveEta = (inCoast > 0.5 && surfRaw.a > 0.5) ? surfRaw.r : -0.05;
    float reachY = inCoast > 0.5 ? max(liveEta, wetRaw.r) : liveEta;
    float memHumid = inCoast > 0.5 ? clamp(wetRaw.g, 0.0, 1.0) : 0.0;
    float recentImpact = inCoast > 0.5 ? clamp(wetRaw.b, 0.0, 1.0) : 0.0;
    float creviceMem = inCoast > 0.5 ? clamp(wetRaw.a, 0.0, 1.0) : 0.0;

    // 1. Triplanar micro-rock grain, fissures & geological strata
    vec3 rockCoord = vec3(
      vWorldPos.x * 0.96 + vWorldPos.y * 0.22,
      vWorldPos.y * 1.18 - vWorldPos.z * 0.16,
      vWorldPos.z * 0.96
    );
    vec4 mac = sampleRockTriplanar(rockCoord, geomN, 0.52);
    vec4 mic = sampleRockTriplanar(rockCoord + vec3(3.1, 1.7, 5.3), geomN, 2.40);

    float sideWeight = 1.0 - pow(abs(geomN.y), 1.35);
    float grain  = mac.r * 0.42 + mic.r * 0.58;
    float cracks = clamp((mac.g * 0.65 + mic.g * 0.22) * (0.35 + 0.65 * sideWeight), 0.0, 1.0);
    float strata = mix(grain, mac.b * 0.72 + mic.b * 0.28, sideWeight);

    vec3 nMacro = sampleRockTriplanarNormal(rockCoord, geomN, 0.52, mix(0.72, 1.32, sideWeight));
    vec3 N = sampleRockTriplanarNormal(rockCoord + vec3(3.1, 1.7, 5.3), nMacro, 2.40, 0.92);

    // 2. Real Waterline, Splash-Memory Wetness & Independent Rain Wetness (Section 9.1)
    float yDiff = vWorldPos.y - liveEta;
    float transW = clamp(max(0.025, fwidth(vWorldPos.y) * 1.4), 0.025, 0.06);
    float crackCapillary = cracks * 0.032; // Capillary moisture lingers slightly higher inside cracks

    float submergedMask = 1.0 - smoothstep(-0.04, 0.02, yDiff);
    float activeWetMask = 1.0 - smoothstep(-transW * 0.5, transW + crackCapillary, yDiff);
    float dryEdge = 0.055 + 0.065 * sideWeight + crackCapillary;
    float porousReach = reachY + (grain - 0.5) * 0.085;
    float memoryBand = 1.0 - smoothstep(-dryEdge, dryEdge, vWorldPos.y - porousReach);
    float memoryWetMask = memoryBand * memHumid * (0.72 + 0.28 * (1.0 - vCavityAO));

    float waveWetness = uEnableCoastWetness > 0.5
      ? clamp(max(max(submergedMask, activeWetMask * 0.98), memoryWetMask * 0.78), 0.0, 1.0)
      : 0.0;
    // Rain provides a broad matte-damp floor on upper stone without creating impact gloss or splash lines!
    float rainWetness = clamp(uRainIntensity * (0.58 + 0.22 * max(0.0, geomN.y)), 0.0, 0.80);
    float totalWetness = max(waveWetness, rainWetness);

    // Diagnostic Debug View 37: Real Waterline & Rock Base Profile
    if (uDebugView == 37) {
      float wlBand = 1.0 - smoothstep(0.0, 0.025, abs(yDiff));
      float zeroYBand = 1.0 - smoothstep(0.0, 0.015, abs(vWorldPos.y));
      vec3 baseCol = yDiff < 0.0 ? vec3(0.06, 0.32, 0.42) : vec3(0.36, 0.34, 0.30);
      baseCol *= (0.55 + 0.45 * max(0.0, geomN.y));
      baseCol = mix(baseCol, vec3(0.10, 0.95, 1.0), wlBand);
      baseCol = mix(baseCol, vec3(1.0, 0.85, 0.2), zeroYBand * 0.55);
      gl_FragColor = vec4(baseCol, 1.0);
      return;
    }

    // Diagnostic Debug View 42: Wetness Memory & Rain Separation
    if (uDebugView == 42) {
      float wlLine = 1.0 - smoothstep(0.0, 0.022, abs(yDiff));
      float reachLine = (1.0 - smoothstep(0.0, 0.022, abs(vWorldPos.y - reachY))) * step(0.05, memHumid);
      vec3 dbg = vec3(activeWetMask, memoryWetMask, rainWetness);
      dbg = mix(dbg, vec3(0.0, 1.0, 1.0), wlLine);
      dbg = mix(dbg, vec3(1.0, 0.92, 0.1), reachLine);
      gl_FragColor = vec4(dbg, 1.0);
      return;
    }

    // 3. Natural Coastal Granite/Basalt Albedo with Continuous Multi-Face Geological Bedding (V4.2.1 Section 5.2)
    // Breaks up large uniform slate-blue side patches with warm ochre/weathered bands, cool basalt veins & pale quartz speckles
    vec3 warmGrayBrown = vec3(0.228, 0.200, 0.166);
    vec3 ironWeathered = vec3(0.258, 0.196, 0.148);
    vec3 coolSlateGray = vec3(0.132, 0.140, 0.150);
    vec3 darkBasalt    = vec3(0.088, 0.094, 0.102);
    vec3 paleMineral   = vec3(0.305, 0.288, 0.258);
    vec3 darkCrevice   = vec3(0.058, 0.062, 0.068);

    float macroTint = fbm3D(vWorldPos * 0.92 + vec3(2.4, 0.0, 1.7));
    float midMineral = fbm3D(vWorldPos * 3.6 + vec3(7.1, 2.3, 4.9));
    // Continuous tilted 3D bedding bands spanning across multiple rock faces without flat side patches
    float strata3D = vBedding * 2.0 + (macroTint - 0.5) * 0.56 + (mac.r - 0.5) * 0.09;
    float phase = strata3D * 0.5 + midMineral * 0.084;
    float aa = max(fwidth(phase), 0.006);
    float vein = (1.0 - smoothstep(0.006, 0.016 + aa, abs(fract(phase)-0.32)))
      * (1.0-smoothstep(0.026,0.09,aa)) * smoothstep(0.35,0.66,midMineral);
    float seam = (1.0 - smoothstep(0.012, 0.046 + aa, abs(fract(phase)-0.79)))
      * (1.0-smoothstep(0.05,0.15,aa));
    cracks = clamp(cracks + seam * (0.24 + sideWeight * 0.52), 0., 1.);
    float bandWave = 0.5 + 0.5 * sin(strata3D * 3.14159 + 0.45 * sin(strata3D * 6.28318));
    float warmBand = smoothstep(0.32, 0.78, bandWave * 0.62 + midMineral * 0.38);
    float darkVein = smoothstep(0.62, 0.88, fbm3D(vWorldPos * 2.1 + vec3(0.0, strata3D * 0.5, 3.2))) * sideWeight;

    vec3 dryAlbedo = mix(coolSlateGray, warmGrayBrown, smoothstep(0.20, 0.80, strata * 0.32 + grain * 0.24 + macroTint * 0.22 + warmBand * 0.22));
    // Localized iron-oxide weathered mineral streaks & dark volcanic pockets on steep sides
    float oxideStreak = smoothstep(0.56, 0.86, bandWave * 0.55 + macroTint * 0.45) * (0.35 + 0.65 * sideWeight);
    dryAlbedo = mix(dryAlbedo, ironWeathered, oxideStreak * 0.34);
    dryAlbedo = mix(dryAlbedo, darkBasalt, darkVein * 0.42);

    // Sun-bleached mineral & dried sea-salt traces on upper dry exposed faces
    float saltHeight = smoothstep(0.12, 0.42, vWorldPos.y - liveEta);
    float mineralSpeck = smoothstep(0.50, 0.82, mic.r * 0.62 + midMineral * 0.38) * saltHeight * (0.42 + 0.58 * max(0.0, geomN.y));
    dryAlbedo = mix(dryAlbedo, paleMineral, mineralSpeck * 0.54);
    // Thin shear joints cut through the mineral beds. Screen-space widths
    // suppress shimmer when the entire seam would occupy one pixel.
    float joint = dot(vWorldPos,vec3(.93,-.44,.58)) + .22*midMineral + .065*mac.a;
    float width = max(.004,fwidth(joint));
    float fracture = (1.-smoothstep(.002,.012+width,abs(fract(joint)-.46)))
      * (1.-smoothstep(.009,.036,width)) * smoothstep(.28,.59,macroTint);
    cracks = clamp(cracks + fracture*.86,0.,1.);
    float grit = valueNoise3D(vWorldPos*vec3(85.,118.,91.));
    float resolveGrit = 1.-smoothstep(.003,.016,length(fwidth(vWorldPos)));
    float chips = smoothstep(.66,.82,grit) * resolveGrit;
    dryAlbedo *= 1. + (grit-.5)*.49*resolveGrit;
    dryAlbedo = mix(dryAlbedo, paleMineral, clamp(vein * .87 + chips*.56,0.,1.));
    dryAlbedo = mix(dryAlbedo, darkCrevice, cracks * 0.65);
    dryAlbedo *= 0.82 + 0.24 * warmBand + 0.12 * midMineral;

    // Subtle intertidal olive sea-moss band near mean waterline
    float tidalZone = 1.0 - smoothstep(0.03, 0.22, abs(vWorldPos.y - 0.04 + 0.19 * (midMineral-0.5) + 0.06 * (grain-0.5)));
    float mossPatch = smoothstep(0.42, 0.76, fbm3D(vWorldPos * 2.5)) * (0.35 + 0.65 * max(0.0, geomN.y));
    vec3 mossAlbedo = vec3(0.056, 0.090, 0.044);
    dryAlbedo = mix(dryAlbedo, mossAlbedo, tidalZone * mossPatch * 0.78);

    // Physical pore darkening on wet stone (single attenuation — never double-darken submerged stone!)
    vec3 wetDarken = mix(vec3(1.0), vec3(0.52, 0.54, 0.58), smoothstep(0.0, 0.85, totalWetness));
    // Expose mineral grain in shade using the existing triplanar samples.
    float flecks = clamp((mic.r - 0.5) * 1.35 + (mac.r - 0.5) * 0.65, -0.4, 0.4);
    vec3 rockAlbedo = dryAlbedo * wetDarken * (1.0 + flecks * (0.42 + 0.42 * sideWeight));

    // Physically calibrated roughness ranges with mixed crisp cleaved vs weathered faces (Section 9.1 & 5.2):
    // Dry: 0.76..0.92 | Damp/Rain: 0.42..0.68 | Fresh wave-washed film: 0.18..0.34
    float weatheredMask = clamp(oxideStreak * 0.55 + (1.0 - grain) * 0.45, 0.0, 1.0);
    float dryRough = clamp(0.76 + weatheredMask * 0.12 + cracks * 0.04, 0.76, 0.92);
    float dampRough = clamp(0.42 + weatheredMask * 0.20 + cracks * 0.06, 0.42, 0.68);
    float freshFilmRough = clamp(0.18 + weatheredMask * 0.11 + cracks * 0.05, 0.18, 0.34);

    float freshWashWeight = clamp(max(activeWetMask, memoryWetMask * (0.55 + 0.45 * recentImpact)), 0.0, 1.0);
    float rockRoughness = mix(dryRough, dampRough, smoothstep(0.08, 0.75, totalWetness));
    rockRoughness = mix(rockRoughness, freshFilmRough, pow(freshWashWeight, 1.25));

    float cavityAO = clamp(mix(0.58, 1.0, vCavityAO) * (1.0 - cracks * 0.36) * (0.86 + 0.14 * mac.a), 0.40, 1.0);

    // 4. Physically-Based Hemisphere Sky + Sun + Ocean Bounce Lighting (Storm-readable!)
    float sunVis = cloudSunVisibility(uCloudMap,vWorldPos.xz,uSunDir,uCloudBase,uCloudCoverage,uCloudDensity);
    if(uDebugView==50) {
      gl_FragColor=vec4(vec3(sunVis*smoothstep(-.00465,.00465,uSunDir.y)),1.);
      return;
    }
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

    float skyUpWeight = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    skyZenith = mix(skyZenith,cloudySky(uCloudMap,vec3(0.,.88,-.47),skyZenith,7.),.28);
    skyHorizon = mix(skyHorizon,cloudySky(uCloudMap,vec3(0.,.24,-.97),skyHorizon,7.),.28);
    vec3 hemiSky = mix(skyHorizon * 0.86, skyZenith, skyUpWeight);
    // In overcast/storm conditions, marine horizon & foaming sea bounce light keeps basalt facets readable!
    float stormFactor = smoothstep(0.55, 0.98, uCloudCoverage);
    float stormLift = mix(1.0, 2.35, stormFactor);
    float sideFacingCam = clamp(dot(N, V) * 0.5 + 0.5, 0.0, 1.0);
    vec3 stormMarineFill = vec3(0.055, 0.072, 0.088) * stormFactor * (0.55 + 0.45 * skyUpWeight + 0.35 * sideFacingCam) * uColorTempTint * skyFill(uSunDir.y);
    vec3 oceanBounce = (skyHorizon * vec3(0.32, 0.56, 0.64) + sunCol * vec3(0.03, 0.12, 0.14) * 0.25) *
      clamp(0.75 - 0.45 * N.y, 0.0, 1.0) * (0.75 + 0.38 * sideFacingCam);

    vec3 diffuseLight = (hemiSky * (1.02 * stormLift) + oceanBounce * (0.95 * stormLift) + stormMarineFill) * cavityAO
      + sunCol * NdotL * (0.54 + 0.46 * cavityAO) * 0.88
      + vec3(0.65, 0.78, 1.0) * uLightningFlash * 0.52 * cavityAO;

    // A little neutral diffuse skylight on side faces keeps blue ocean bounce
    // from obscuring the ochre bedding in shadow.
    float fill = dot(diffuseLight, vec3(0.2126, 0.7152, 0.0722));
    vec3 shade = mix(diffuseLight, vec3(fill * 1.38), (0.28 + sideWeight * 0.48) * (1.0 - NdotL));
    vec3 color = rockAlbedo * shade;

    // 5. Dielectric Specular Reflection (crisp water-coat ONLY on actually wave-wet/rain-wet stone!)
    vec3 R = reflect(-V, N);
    R.y = max(R.y, 0.02);
    vec3 skyRefl = computeSkyRadiance(
      normalize(R), uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );
    skyRefl = cloudySky(uCloudMap,R,skyRefl,3.+3.*rockRoughness);
    // In storm conditions, wet basalt ridges catch bright overcast marine sheen so edges read cleanly
    vec3 stormWetRefl = max(skyRefl, vec3(0.085, 0.105, 0.125) * stormFactor * uColorTempTint);

    float f0 = mix(0.024, 0.0204, totalWetness);
    float fresnel = f0 + (1.0 - f0) * pow(1.0 - NdotV, 5.0);
    // Modulate wet sheen by grain & micro-AO so wet edge never looks like a uniform plastic outline
    float sheenBreakup = 0.65 + 0.35 * grain;
    float wetSheenWeight = pow(clamp(freshWashWeight * 0.90 + rainWetness * 0.48, 0.0, 1.0), 1.25);
    float envReflMask = fresnel * mix(0.06, 0.76, wetSheenWeight) * sheenBreakup * cavityAO;
    color = mix(color, stormWetRefl * mix(1.0, 1.55, stormFactor), clamp(envReflMask, 0.0, 0.82));

    vec3 H = normalize(uSunDir + V);
    float NdotH = max(dot(N, H), 0.0);
    float D = distributionGGX(NdotH, rockRoughness);
    float G = geometrySmith(NdotV, max(NdotL, 0.01), rockRoughness);
    float specBRDF = (D * G * fresnel) / max(4.0 * NdotV * max(NdotL, 0.08), 0.06);
    color += sunCol * min(specBRDF * NdotL * mix(0.08, 0.92, freshWashWeight * 0.82 + rainWetness * 0.25), 2.1) * sheenBreakup * cavityAO;

    // The last centimetres of wet wall see dark water instead of open sky.
    float waterline = (1.-smoothstep(.0,.105,abs(yDiff))) * inCoast * surfRaw.a;
    color *= 1.-waterline*(.19+.12*sideWeight);

    // 6. Residual Foam Trapped in Intertidal Rock Crevices (strictly driven by real contact & foam memory!)
    if (uEnableCoastWetness > 0.5 && creviceMem > 0.06) {
      float crevZone = (1.0 - smoothstep(0.0, 0.14, max(0.0, vWorldPos.y - reachY))) * smoothstep(-0.06, 0.01, yDiff);
      float hollowMask = (1.0 - smoothstep(0.24, 0.62, vCavityAO)) * 0.72 + cracks * 0.48;
      float creviceTrap = clamp(hollowMask * crevZone * creviceMem * 1.45, 0.0, 1.0);
      if (creviceTrap > 0.14) {
        vec4 bTex = texture2D(uFoamDetailTex, vWorldPos.xz * 3.4);
        float bubbleLace = smoothstep(0.40, 0.80, creviceTrap * (0.42 + 0.78 * bTex.r) - bTex.b * 0.50);
        vec3 crevFoamCol = vec3(0.78, 0.84, 0.87) * (hemiSky * 0.90 * stormLift + sunCol * (NdotL * 0.45 + 0.15));
        color = mix(color, crevFoamCol, clamp(bubbleLace * 0.76, 0.0, 0.78));
      }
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
  ${cloudMapGlsl}
  uniform sampler2D uCloudMap;
  uniform float uCloudBase;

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
    vec3 sunCol = computeSunColor(uSunDir, uSkyTurbidity) * uSunIntensity * cloudSunVisibility(uCloudMap,vWorldPos.xz,uSunDir,uCloudBase,uCloudCoverage,uCloudDensity) * uColorTempTint;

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

export interface CoastShaderUniformBinding {
  boundsMin: THREE.Vector2;
  boundsSize: THREE.Vector2;
  sdfAtlas: THREE.Texture;
  heightParamsA: THREE.Vector4;
  heightParamsB: THREE.Vector4;
  atlasInfo: THREE.Vector4;
  encoded: number;
  outputs: CoastOutputs;
}

/**
 * Builds the foreground wet sandy shoreline, seabed-anchored geological coastal rocks
 * with true world-space waterline & wetness memory, and distant horizon islands.
 */
export class Shoreline {
  public readonly group = new THREE.Group();
  public rockMeshesData: RockWorldMeshData[] = [];

  private readonly rockMeshes: THREE.Mesh[] = [];
  private readonly staticGeometries: THREE.BufferGeometry[] = [];
  private readonly plants: DunePlants;
  readonly swash = new SwashMemory();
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
  private currentTier: QualityTier;
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();

  constructor(tier: QualityTier = 'high') {
    this.currentTier = tier;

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
      uCloudMap: { value: this.fallbackBlackTex },
      uCloudBase: { value: 1280 },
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
      uDebugView: { value: 0 },
    });

    this.beachMat = new THREE.ShaderMaterial({
      vertexShader: COAST_VERT,
      fragmentShader: BEACH_FRAG,
      uniforms: {
        ...sharedUniforms(),uSwash:{value:this.fallbackBlackTex},
        uSwashRegion:{value:this.swash.region},uUseSwash:{value:0}
      },
    });

    this.rockMat = new THREE.ShaderMaterial({
      vertexShader: COAST_VERT,
      fragmentShader: ROCK_FRAG,
      uniforms: {
        ...sharedUniforms(),
        uCoastBoundsMin: { value: new THREE.Vector2(COAST_BOUNDS.minX, COAST_BOUNDS.minZ) },
        uCoastBoundsSize: { value: new THREE.Vector2(COAST_BOUNDS.sizeX, COAST_BOUNDS.sizeZ) },
        uRockSdfAtlas: { value: this.fallbackBlackTex },
        uSdfHeightParamsA: { value: new THREE.Vector4(-2.2, -0.6, 0.8, 0.96) },
        uSdfHeightParamsB: { value: new THREE.Vector4(7, 27, 31, 1.5) },
        uSdfAtlasInfo: { value: new THREE.Vector4(8, 4, 0.5 / 480, 0.5 / 320) },
        uCoastEncoded: { value: 0.0 },
        uCoastSurfaceTex: { value: this.fallbackBlackTex },
        uCoastWetMemoryTex: { value: this.fallbackBlackTex },
        uEnableCoastWetness: { value: 1.0 },
      },
    });

    this.islandMat = new THREE.ShaderMaterial({
      vertexShader: COAST_VERT,
      fragmentShader: ISLAND_FRAG,
      uniforms: sharedUniforms(),
    });

    const sand = this.beachMat.uniforms;
    sand.uDuneWind = { value: new THREE.Vector2() };
    sand.uBreeze = { value: 0 };
    this.plants = new DunePlants(sand,tier);
    sand.uCover = { value: this.plants.footprint };
    this.group.add(this.plants.group);
    this.buildBeachMesh();
    this.rebuildCoastalRocks(tier);
    this.buildDistantIslands();
  }

  private buildBeachMesh(): void {
    const { width, depth, segX, segZ, centerZ } = BEACH_MESH_CONFIG;
    const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const ao = new Float32Array(pos.count).fill(1.0);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i) + centerZ;
      const y = beachElevation(x, z);
      pos.setXYZ(i, x, y, z);
    }
    geo.setAttribute('aCavityAO', new THREE.BufferAttribute(ao, 1));
    geo.computeVertexNormals();
    this.staticGeometries.push(geo);

    const mesh = new THREE.Mesh(geo, this.beachMat);
    mesh.renderOrder = 0;
    this.group.add(mesh);
  }

  public rebuildCoastalRocks(tier: QualityTier): RockWorldMeshData[] {
    this.currentTier = tier;
    for (const m of this.rockMeshes) {
      this.group.remove(m);
      m.geometry.dispose();
    }
    this.rockMeshes.length = 0;

    this.rockMeshesData = buildAllCoastalRockMeshes(tier);
    for (const data of this.rockMeshesData) {
      const mesh = new THREE.Mesh(data.geometry, this.rockMat);
      // World metric Y is baked directly into rock vertices (NO duplicate y = -0.16 offset!)
      mesh.position.set(data.rock.x, 0, data.rock.z);
      mesh.renderOrder = 1;
      this.group.add(mesh);
      this.rockMeshes.push(mesh);
    }
    return this.rockMeshesData;
  }

  public applyQuality(profile: QualityProfile): RockWorldMeshData[] {
    this.plants.quality(profile.tier);
    if (profile.tier !== this.currentTier) {
      return this.rebuildCoastalRocks(profile.tier);
    }
    return this.rockMeshesData;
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
      this.staticGeometries.push(geo);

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
    foamDetailTex?: THREE.Texture,
    coastBinding?: CoastShaderUniformBinding,
    cloudMap?: THREE.Texture,
    dt = 0
  ): void {
    if (renderer) {
      this.ensureRockDetailBaked(renderer);
    }

    computeSunDirection(state.sunElevation, state.sunAzimuth, this.sunDir);
    kelvinToTint(state.colorTemperature, this.colorTint);

    const sand = this.beachMat.uniforms;
    if(renderer && coastBinding && this.currentTier !== 'low'){
      sand.uSwash.value=this.swash.update(renderer,coastBinding.outputs.surface,coastBinding.encoded,dt);
      sand.uUseSwash.value=1;
    }else{
      this.swash.reset();
      sand.uUseSwash.value=0;
    }
    sand.uDuneWind.value.set(Math.sin(state.windDirection),Math.cos(state.windDirection));
    sand.uBreeze.value = Math.min(1,state.windSpeed/20);
    const mats = [this.beachMat, this.rockMat, this.islandMat];
    for (const m of mats) {
      m.uniforms.uTime.value = time;
      m.uniforms.uCameraPos.value.copy(cameraPos);
      m.uniforms.uSunDir.value.copy(this.sunDir);
      m.uniforms.uSunIntensity.value = state.sunIntensity;
      m.uniforms.uSkyTurbidity.value = state.skyTurbidity;
      m.uniforms.uCloudMap.value = cloudMap ?? this.fallbackBlackTex;
      m.uniforms.uCloudBase.value = state.cloudProfile.base + .29*state.cloudProfile.depth;
      m.uniforms.uCloudCoverage.value = state.cloudCoverage;
      m.uniforms.uCloudDensity.value = state.cloudDensity;
      m.uniforms.uFogDensity.value = state.fogDensity;
      m.uniforms.uVisibility.value = state.visibility;
      m.uniforms.uRainIntensity.value = state.rainIntensity;
      m.uniforms.uWaveHeight.value = state.waveHeight;
      m.uniforms.uColorTempTint.value.copy(this.colorTint);
      m.uniforms.uLightningFlash.value = state.lightningFlash;
      m.uniforms.uLightningDir.value.copy(state.lightningDirection);
      m.uniforms.uDebugView.value = state.debugView;

      if (foamHistoryTex && m.uniforms.uFoamHistoryTex) {
        m.uniforms.uFoamHistoryTex.value = foamHistoryTex;
      }
      if (foamDetailTex && m.uniforms.uFoamDetailTex) {
        m.uniforms.uFoamDetailTex.value = foamDetailTex;
      }
    }

    if (coastBinding) {
      const ru = this.rockMat.uniforms;
      ru.uCoastBoundsMin.value.copy(coastBinding.boundsMin);
      ru.uCoastBoundsSize.value.copy(coastBinding.boundsSize);
      ru.uRockSdfAtlas.value = coastBinding.sdfAtlas;
      ru.uSdfHeightParamsA.value.copy(coastBinding.heightParamsA);
      ru.uSdfHeightParamsB.value.copy(coastBinding.heightParamsB);
      ru.uSdfAtlasInfo.value.copy(coastBinding.atlasInfo);
      ru.uCoastEncoded.value = coastBinding.encoded;
      ru.uCoastSurfaceTex.value = coastBinding.outputs.surface;
      ru.uCoastWetMemoryTex.value = coastBinding.outputs.wetMemory;
      ru.uEnableCoastWetness.value = state.enableCoastWetness ? 1.0 : 0.0;
    }
  }

  public renderDunes(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) {
    // The original ocean presets look out to sea with all vegetation behind them.
    // Include oblique views even if the camera is standing seaward of the grass.
    const halfWidth = Math.atan(camera.aspect * Math.tan(THREE.MathUtils.degToRad(camera.fov * .5)));
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    this.plants.group.visible = camera.position.z > 10.25 || forward.z > -Math.sin(halfWidth);
    this.plants.shade(renderer, this.sunDir,
      this.sunDir.y > -.00465 && this.currentTier !== 'low' && this.beachMat.uniforms.uDebugView.value === 0);
  }

  public dispose(): void {
    for (const g of this.staticGeometries) g.dispose();
    for (const m of this.rockMeshes) m.geometry.dispose();
    this.swash.dispose();
    this.plants.dispose();
    this.beachMat.dispose();
    this.rockMat.dispose();
    this.islandMat.dispose();
    this.rockDetailRT.dispose();
    this.bakeMesh.geometry.dispose();
    this.bakeMat.dispose();
    this.fallbackBlackTex.dispose();
  }
}
