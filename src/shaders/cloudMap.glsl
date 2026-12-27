// Equal azimuth, more rows allocated to the lower 35 degrees.
// Repeat in azimuth keeps the +Z seam continuous even at coarse mip levels.
vec2 cloudMapUv(vec3 ray) {
  float elevation = asin(clamp(ray.y,0.,1.)) * (2./3.14159265);
  float longitude = dot(ray.xz,ray.xz) < 1e-10 ? 0. : atan(ray.x,-ray.z);
  return vec2(longitude / 6.28318531 + .5, 2.*elevation/(1.+elevation));
}
vec3 cloudMapDir(vec2 uv) {
  float a = (uv.x-.5)*6.28318531;
  float h = uv.y/(2.-uv.y)*1.57079633;
  return vec3(sin(a)*cos(h),sin(h),-cos(a)*cos(h));
}

// All surface materials project direct light into the same advected cloud map.
float cloudSunVisibility(sampler2D clouds, vec2 xz, vec3 sun, float baseHeight,
                         float coverage, float density) {
  // The world-space receiver looks up the same column of cloud as the
  // camera at the origin. Reconstruct optical depth from filtered opacity.
  // Do not multiply a second full layer of overcast over the local cloud.
  if (sun.y <= -.00465) return 0.;
  float closed = smoothstep(.54,.98,coverage)*clamp(.79*density,0.,1.);
  float grazing = smoothstep(.018,.145,sun.y);
  float deckT = 1.-closed*.91;
  vec3 ray = normalize(sun + vec3(xz.x,0.,xz.y)*max(sun.y,0.)/max(baseHeight,1.));
  // Broaden the penumbra at low angles and keep the solar footprint
  // approximately constant in angular units across all quality tiers.
  float lod = clamp(log2(float(textureSize(clouds,0).x)*.00172)+1.4*(1.-grazing),0.,4.);
  float alpha = textureLod(clouds,cloudMapUv(ray),lod).a;
  float tau = -log(max(1.-alpha,.012));
  float beam = exp(-tau*mix(.64,1.04,smoothstep(.32,1.06,density)));
  // Toward the horizon the visible dome fades to haze; avoid projecting
  // its cutoff as a hard streak. Diffuse skylight is evaluated separately.
  return mix(deckT,min(deckT,.038+.962*beam),grazing);
}

// Cloud RGB is already premultiplied in linear light.
vec3 cloudySky(sampler2D clouds, vec3 ray, vec3 clear, float lod) {
  vec4 cloud = textureLod(clouds,cloudMapUv(normalize(ray)),lod);
  return clear*(1.-cloud.a) + cloud.rgb;
}
