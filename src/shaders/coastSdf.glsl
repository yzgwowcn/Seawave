// Seawave V4.2 — Shared Coastal Bounds, R8 2D-Atlas Rock SDF Sampler & Float/RGBA8 Codec
// Included by CoastalInteraction, Ocean, Shoreline, and Debug visualizations.

uniform vec2 uCoastBoundsMin;    // (-12.0, -7.0)
uniform vec2 uCoastBoundsSize;   // (24.0, 16.0)
uniform sampler2D uRockSdfAtlas;
uniform vec4 uSdfHeightParamsA;  // (yMin, yBandLo, yBandHi, yMax)
uniform vec4 uSdfHeightParamsB;  // (bandIdxLo, bandIdxHi, lastSliceIdx, maxDist)
uniform vec4 uSdfAtlasInfo;      // (atlasCols, atlasRows, halfTexelX, halfTexelY)
uniform float uCoastEncoded;     // 0.0 = HalfFloat RT, 1.0 = RGBA8 encoded fallback

vec2 worldXZToCoastUv(vec2 worldXZ) {
  return (worldXZ - uCoastBoundsMin) / uCoastBoundsSize;
}

float coastDomainMask(vec2 worldXZ) {
  vec2 uv = worldXZToCoastUv(worldXZ);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return 1.0;
}

// Smooth fade only in the outermost ~1.0m border of the local domain so coastal visuals blend seamlessly
float coastEdgeFade(vec2 worldXZ) {
  vec2 distMin = worldXZ - uCoastBoundsMin;
  vec2 distMax = (uCoastBoundsMin + uCoastBoundsSize) - worldXZ;
  float edgeDist = min(min(distMin.x, distMax.x), min(distMin.y, distMax.y));
  return smoothstep(0.0, 1.0, edgeDist);
}

float worldYToSdfSlice(float y) {
  float yMin = uSdfHeightParamsA.x;
  float yBandLo = uSdfHeightParamsA.y;
  float yBandHi = uSdfHeightParamsA.z;
  float yMax = uSdfHeightParamsA.w;
  float idxLo = uSdfHeightParamsB.x;
  float idxHi = uSdfHeightParamsB.y;
  float lastIdx = uSdfHeightParamsB.z;

  if (y <= yMin) return 0.0;
  if (y >= yMax) return lastIdx;
  if (y <= yBandLo) {
    return ((y - yMin) / max(0.001, yBandLo - yMin)) * idxLo;
  }
  if (y <= yBandHi) {
    return idxLo + ((y - yBandLo) / max(0.001, yBandHi - yBandLo)) * (idxHi - idxLo);
  }
  return idxHi + ((y - yBandHi) / max(0.001, yMax - yBandHi)) * (lastIdx - idxHi);
}

float sampleRockSdfSlice(vec2 uv, float sliceIdx) {
  float cols = uSdfAtlasInfo.x;
  float rows = uSdfAtlasInfo.y;
  vec2 halfTex = uSdfAtlasInfo.zw;
  vec2 clampedUv = clamp(uv, halfTex, vec2(1.0) - halfTex);
  float col = mod(sliceIdx, cols);
  float row = floor(sliceIdx / cols);
  vec2 atlasUv = (vec2(col, row) + clampedUv) / vec2(cols, rows);
  float enc = texture2D(uRockSdfAtlas, atlasUv).r;
  return (enc * 2.0 - 1.0) * uSdfHeightParamsB.w;
}

// Trilinear horizontal cross-section signed distance d(p, y) in meters (outside > 0, inside < 0)
float sampleRockSdf(vec2 worldXZ, float worldY) {
  float maxD = uSdfHeightParamsB.w;
  vec2 uv = worldXZToCoastUv(worldXZ);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return maxD;
  if (worldY >= uSdfHeightParamsA.w) return maxD;

  float fk = clamp(worldYToSdfSlice(worldY), 0.0, uSdfHeightParamsB.z);
  float k0 = floor(fk);
  float k1 = min(uSdfHeightParamsB.z, k0 + 1.0);
  float tk = fk - k0;

  float d0 = sampleRockSdfSlice(uv, k0);
  float d1 = sampleRockSdfSlice(uv, k1);
  return mix(d0, d1, tk);
}

// Horizontal outward normal n = normalize(grad_xz d) and gradient magnitude in .z
vec3 sampleRockSdfNormal(vec2 worldXZ, float worldY, float epsMeters) {
  float dPx = sampleRockSdf(worldXZ + vec2(epsMeters, 0.0), worldY);
  float dMx = sampleRockSdf(worldXZ - vec2(epsMeters, 0.0), worldY);
  float dPz = sampleRockSdf(worldXZ + vec2(0.0, epsMeters), worldY);
  float dMz = sampleRockSdf(worldXZ - vec2(0.0, epsMeters), worldY);
  vec2 g = vec2(dPx - dMx, dPz - dMz) / max(2.0 * epsMeters, 0.001);
  float mag = length(g);
  if (mag < 0.05) {
    return vec3(0.0, 0.0, 0.0);
  }
  return vec3(g / mag, mag);
}

// Float / RGBA8 codec for local coastal render targets (Section 10.2 fallback)
vec4 encodeCoastSurface(float eta, vec2 uIn, float valid) {
  if (uCoastEncoded < 0.5) {
    return vec4(eta, uIn.x, uIn.y, valid);
  }
  return vec4(
    clamp(0.5 + eta / 6.0, 0.0, 1.0),
    clamp(0.5 + uIn.x / 12.0, 0.0, 1.0),
    clamp(0.5 + uIn.y / 12.0, 0.0, 1.0),
    clamp(valid, 0.0, 1.0)
  );
}

vec4 decodeCoastSurface(vec4 raw) {
  if (uCoastEncoded < 0.5) return raw;
  return vec4(
    (raw.r - 0.5) * 6.0,
    (raw.g - 0.5) * 12.0,
    (raw.b - 0.5) * 12.0,
    raw.a
  );
}

vec4 encodeCoastFlow(vec2 uFlow, float impact, float validWater) {
  if (uCoastEncoded < 0.5) {
    return vec4(uFlow.x, uFlow.y, impact, validWater);
  }
  return vec4(
    clamp(0.5 + uFlow.x / 12.0, 0.0, 1.0),
    clamp(0.5 + uFlow.y / 12.0, 0.0, 1.0),
    clamp(impact, 0.0, 1.0),
    clamp(validWater, 0.0, 1.0)
  );
}

vec4 decodeCoastFlow(vec4 raw) {
  if (uCoastEncoded < 0.5) return raw;
  return vec4(
    (raw.r - 0.5) * 12.0,
    (raw.g - 0.5) * 12.0,
    raw.b,
    raw.a
  );
}

vec4 encodeCoastWet(float reachY, float wetness, float impactMem, float creviceFoam) {
  if (uCoastEncoded < 0.5) {
    return vec4(reachY, wetness, impactMem, creviceFoam);
  }
  return vec4(
    clamp((reachY + 1.5) / 4.0, 0.0, 1.0),
    clamp(wetness, 0.0, 1.0),
    clamp(impactMem, 0.0, 1.0),
    clamp(creviceFoam, 0.0, 1.0)
  );
}

vec4 decodeCoastWet(vec4 raw) {
  if (uCoastEncoded < 0.5) return raw;
  return vec4(
    raw.r * 4.0 - 1.5,
    raw.g,
    raw.b,
    raw.a
  );
}

// Signed rise-rate codec (filtered d(eta)/dt & raw d(eta)/dt in [-2.5, +2.5] m/s)
vec4 encodeCoastRise(float filteredRise, float rawRise, float hasPrev, float validWater) {
  if (uCoastEncoded < 0.5) {
    return vec4(filteredRise, rawRise, hasPrev, validWater);
  }
  return vec4(
    clamp(0.5 + filteredRise / 5.0, 0.0, 1.0),
    clamp(0.5 + rawRise / 5.0, 0.0, 1.0),
    clamp(hasPrev, 0.0, 1.0),
    clamp(validWater, 0.0, 1.0)
  );
}

vec4 decodeCoastRise(vec4 raw) {
  if (uCoastEncoded < 0.5) return raw;
  return vec4(
    (raw.r - 0.5) * 5.0,
    (raw.g - 0.5) * 5.0,
    raw.b,
    raw.a
  );
}
