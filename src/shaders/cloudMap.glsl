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
  vec3 ray = normalize(sun + vec3(xz.x,0.,xz.y)*max(sun.y,.01)/max(baseHeight,1.));
  float patchAlpha = textureLod(clouds,cloudMapUv(ray),2.6).a;
  float deck = smoothstep(.36,.96,coverage)*clamp(density*.85,0.,1.);
  return clamp(1.-max(deck*.92,patchAlpha*.81),.04,1.);
}

// Cloud RGB is already premultiplied in linear light.
vec3 cloudySky(sampler2D clouds, vec3 ray, vec3 clear, float lod) {
  vec4 cloud = textureLod(clouds,cloudMapUv(normalize(ray)),lod);
  return clear*(1.-cloud.a) + cloud.rgb;
}
