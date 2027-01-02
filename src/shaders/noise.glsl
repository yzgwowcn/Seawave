// High-quality procedural noise utilities (Gradient Noise, Rotated FBM, Ridged Multifractal,
// Voronoi glints, Worley Cellular, and Reoriented Normal Mapping)
// Designed to eliminate grid artifacts, polygonal regularity, and axis-aligned repetition.

const mat2 FBM_ROT = mat2(0.80, -0.60, 0.60, 0.80);
const mat2 FBM_ROT2 = mat2(0.60, 0.80, -0.80, 0.60);

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

// Smooth 2D Value Noise with quintic Hermite interpolation
float valueNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));

  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 2D Value Noise with analytical derivatives: returns (value, d/dx, d/dy)
vec3 valueNoise2DDeriv(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));

  float k0 = a;
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;

  float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val, grad);
}

// 2D Gradient (Perlin-style) Noise with analytical derivatives: returns (val in [-1,1], d/dx, d/dy)
// Eliminates axis-aligned lattice artifacts on water ripples & solar glints
vec3 gradNoise2DDeriv(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);

  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

  vec2 ga = normalize(hash22(i + vec2(0.0, 0.0)) * 2.0 - 1.0 + 1e-4);
  vec2 gb = normalize(hash22(i + vec2(1.0, 0.0)) * 2.0 - 1.0 + 1e-4);
  vec2 gc = normalize(hash22(i + vec2(0.0, 1.0)) * 2.0 - 1.0 + 1e-4);
  vec2 gd = normalize(hash22(i + vec2(1.0, 1.0)) * 2.0 - 1.0 + 1e-4);

  float va = dot(ga, f - vec2(0.0, 0.0));
  float vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0));
  float vd = dot(gd, f - vec2(1.0, 1.0));

  float val = va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
  vec2 d = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
    + du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va);
  return vec3(val, d);
}

// Smooth 3D Value Noise for volumetric clouds & rock geology
float valueNoise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);

  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));

  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);

  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);

  return mix(nxy0, nxy1, u.z);
}

// Keep the many ocean noise calls as short loops on ANGLE/D3D instead of
// expanding every octave into the fragment program during cold compilation.
#if defined(IS_OCEAN_FRAGMENT) || defined(IS_CLOUD_FRAGMENT) || defined(BAKE_SURFACE_NOISE)
uniform int uNoiseOctaves;
#else
const int uNoiseOctaves = 4;
#endif

// Rotated 2D FBM (4 octaves)
#if defined(SURFACE_NOISE_TILE) && defined(IS_OCEAN_FRAGMENT)
uniform highp sampler2D uSurfaceNoise;
float fbm2D(vec2 p) { return textureLod(uSurfaceNoise,p/64.+.5,0.).r; }
float ridgedFbm2D(vec2 p) { return textureLod(uSurfaceNoise,p/64.+.5,0.).g; }
#else
float fbm2D(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < uNoiseOctaves; i++) {
    v += amp * valueNoise2D(p);
    p = FBM_ROT * p * 2.03 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return v;
}

// Ridged 2D Multifractal FBM (4 octaves) — creates sharp foam strands, torn webs & rock cracks
float ridgedFbm2D(vec2 p) {
  float sum = 0.0;
  float amp = 0.52;
  float prev = 1.0;
  for (int i = 0; i < uNoiseOctaves; i++) {
    float n = 1.0 - abs(valueNoise2D(p) * 2.0 - 1.0);
    n = n * n;
    sum += n * amp * prev;
    prev = clamp(n * 1.35, 0.25, 1.0);
    p = FBM_ROT * p * 2.11 + vec2(11.4, 27.9);
    amp *= 0.5;
  }
  return clamp(sum, 0.0, 1.0);
}

#endif
// Rotated 3D FBM (4 octaves) for volumetric cloud structure & rock strata
float fbm3D(vec3 p) {
  float v = 0.0;
  float amp = 0.52;
  for (int i = 0; i < uNoiseOctaves; i++) {
    v += amp * valueNoise3D(p);
    p = vec3(
      p.x * 0.80 - p.z * 0.60,
      p.y * 1.02 + 7.13,
      p.x * 0.60 + p.z * 0.80
    ) * 2.04 + vec3(13.7, 5.3, 29.1);
    amp *= 0.49;
  }
  return v;
}

// 3D Worley / Cellular billow noise for cauliflower cloud edges
float worley3D(vec3 p) {
  vec3 n = floor(p);
  vec3 f = fract(p);
  float minDist = 1.0;
  for (int z = -1; z <= 1; z++) {
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 nb = vec3(float(x), float(y), float(z));
        vec3 pt = hash33(n + nb);
        vec3 d = nb + pt - f;
        minDist = min(minDist, dot(d, d));
      }
    }
  }
  return sqrt(minDist);
}

// 2D Worley / Cellular noise: returns distance to nearest feature point (0..1)
float worley2D(vec2 p) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  float minDist = 1.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 neighbor = vec2(float(x), float(y));
      vec2 pt = hash22(n + neighbor);
      vec2 diff = neighbor + pt - f;
      float d = dot(diff, diff);
      minDist = min(minDist, d);
    }
  }
  return sqrt(minDist);
}

// Preserve the sample counts, but avoid expanding every hash on ANGLE.
#if defined(SEAWAVE_BACKGROUND) && defined(IS_OCEAN_FRAGMENT)
uniform ivec3 uGridCounts;
#else
const ivec3 uGridCounts = ivec3(3, 2, 3);
#endif
// Returns (distance, random ID) of the closest glint. Far glints only use
// IDs inside a 0.48 radius, so the farther neighbor on each axis (distance
// >= 0.5) cannot contribute. Near/mid IDs are cross-coupled even outside
// their own radius and both need the full 3x3 search.
vec2 voronoiGlintCell(vec2 p, float jitter, bool farOnly) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  vec2 first = farOnly ? step(vec2(0.5), f) - 1.0 : vec2(-1.0);
  int side = farOnly ? uGridCounts.y : uGridCounts.x;
  float f1 = 8.0;
  float cellId = 0.0;
  for (int y = 0; y < side; y++) {
    for (int x = 0; x < side; x++) {
      vec2 nb = first + vec2(float(x), float(y));
      vec2 rnd = hash22(n + nb);
      vec2 pt = nb + 0.5 + (rnd - 0.5) * jitter;
      vec2 diff = pt - f;
      float d = dot(diff, diff);
      if (d < f1) {
        f1 = d;
        cellId = rnd.x;
      }
    }
  }
  return vec2(sqrt(f1), cellId);
}

// Inverted Worley billow shape
float worleyBillow2D(vec2 p) {
  return clamp(1.0 - worley2D(p), 0.0, 1.0);
}

// Reoriented Normal Mapping (RNM) in Y-up world/tangent space:
// Combines base normal `nBase` (Y-up) with detail normal `nDetail` (Y-up) without flattening!
vec3 blendRNM_YUp(vec3 nBase, vec3 nDetail) {
  vec3 t = vec3(nBase.x, nBase.z, nBase.y) + vec3(0.0, 0.0, 1.0);
  vec3 u = vec3(-nDetail.x, -nDetail.z, nDetail.y);
  vec3 r = t * dot(t, u) - u * t.z;
  return normalize(vec3(r.x, r.z, r.y));
}

#ifdef IS_OCEAN_FRAGMENT
// Triangle-Grid Stochastic Slope Texture Sampler (Heitz & Neyret 2018):
// Partitions UV space into a simplex equilateral triangle lattice, assigns each vertex a deterministic
// random offset and wind-cone rotation (theta in [-spreadRad, +spreadRad]), transforms each sampled
// 2D tangent-space slope vector back into unified UV/world frame via R^T * s, and uses explicit
// rotated textureGrad on continuous screen-space derivatives so tile periodicity and mip blur vanish!
vec2 sampleSlopeStochastic(
  sampler2D tex,
  vec2 uv,
  float spreadRad,
  bool useBA,
  float stochasticMix,
  float gradScale
) {
  // Compute continuous screen-space UV gradients BEFORE simplex cell jumping
  // so WebGL2 hardware mipmap selection NEVER collapses to blurry high mip levels at triangle seams!
  vec2 dUVdx = dFdx(uv) * gradScale;
  vec2 dUVdy = dFdy(uv) * gradScale;

  if (stochasticMix < 0.02) {
#ifdef texture2DGradEXT
    vec4 raw = texture2DGradEXT(tex, uv, dUVdx, dUVdy);
#else
    vec4 raw = texture2D(tex, uv);
#endif
    return (useBA ? raw.ba : raw.rg) * 2.0 - 1.0;
  }

  // Simplex triangle grid transform (equilateral cells of side ~1.0)
  const float K1 = 0.36602540378; // (sqrt(3) - 1) / 2
  vec2 s = uv + (uv.x + uv.y) * K1;
  vec2 i = floor(s);
  vec2 f = fract(s);

  // Determine simplex triangle vertices (v1, v2, v3) and smooth barycentric weights (w1, w2, w3)
  vec2 v1 = i;
  vec2 v2 = i + ((f.x > f.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  vec2 v3 = i + vec2(1.0, 1.0);

  float w1, w2, w3;
  if (f.x > f.y) {
    w1 = 1.0 - f.x;
    w2 = f.x - f.y;
    w3 = f.y;
  } else {
    w1 = 1.0 - f.y;
    w2 = f.y - f.x;
    w3 = f.x;
  }

  // Squared weights vanish strictly at opposite triangle edges
  float bw1 = w1 * w1;
  float bw2 = w2 * w2;
  float bw3 = w3 * w3;

  // Deterministic per-vertex random offset + controlled rotation inside natural wind cone
  vec2 h1 = hash22(v1 * 1.13 + vec2(3.7, 11.1));
  vec2 h2 = hash22(v2 * 1.13 + vec2(3.7, 11.1));
  vec2 h3 = hash22(v3 * 1.13 + vec2(3.7, 11.1));

  float a1 = (hash12(v1 + vec2(19.3, 7.1)) - 0.5) * 2.0 * spreadRad;
  float a2 = (hash12(v2 + vec2(19.3, 7.1)) - 0.5) * 2.0 * spreadRad;
  float a3 = (hash12(v3 + vec2(19.3, 7.1)) - 0.5) * 2.0 * spreadRad;

  float c1 = cos(a1), s1 = sin(a1);
  float c2 = cos(a2), s2 = sin(a2);
  float c3 = cos(a3), s3 = sin(a3);

  mat2 R1 = mat2(c1, -s1, s1, c1);
  mat2 R2 = mat2(c2, -s2, s2, c2);
  mat2 R3 = mat2(c3, -s3, s3, c3);

#ifdef texture2DGradEXT
  vec4 t1 = texture2DGradEXT(tex, R1 * uv + h1, R1 * dUVdx, R1 * dUVdy);
  vec4 t2 = texture2DGradEXT(tex, R2 * uv + h2, R2 * dUVdx, R2 * dUVdy);
  vec4 t3 = texture2DGradEXT(tex, R3 * uv + h3, R3 * dUVdx, R3 * dUVdy);
#else
  vec4 t1 = texture2D(tex, R1 * uv + h1);
  vec4 t2 = texture2D(tex, R2 * uv + h2);
  vec4 t3 = texture2D(tex, R3 * uv + h3);
#endif

  vec2 g1 = (useBA ? t1.ba : t1.rg) * 2.0 - 1.0;
  vec2 g2 = (useBA ? t2.ba : t2.rg) * 2.0 - 1.0;
  vec2 g3 = (useBA ? t3.ba : t3.rg) * 2.0 - 1.0;

  // Rotate each sampled tangent-space slope vector back to unified coordinate frame via R^T!
  vec2 wSlope1 = vec2(c1 * g1.x + s1 * g1.y, -s1 * g1.x + c1 * g1.y);
  vec2 wSlope2 = vec2(c2 * g2.x + s2 * g2.y, -s2 * g2.x + c2 * g2.y);
  vec2 wSlope3 = vec2(c3 * g3.x + s3 * g3.y, -s3 * g3.x + c3 * g3.y);

  // Variance-preserving normalization keeps slope contrast constant across tile centers & edges!
  float normV = inversesqrt(max(bw1 * bw1 + bw2 * bw2 + bw3 * bw3, 1e-4));
  vec2 stochSlope = (wSlope1 * bw1 + wSlope2 * bw2 + wSlope3 * bw3) * normV;

  if (stochasticMix > 0.98) {
    return stochSlope;
  }
#ifdef texture2DGradEXT
  vec4 raw0 = texture2DGradEXT(tex, uv, dUVdx, dUVdy);
#else
  vec4 raw0 = texture2D(tex, uv);
#endif
  vec2 directSlope = (useBA ? raw0.ba : raw0.rg) * 2.0 - 1.0;
  return mix(directSlope, stochSlope, stochasticMix);
}
#endif

