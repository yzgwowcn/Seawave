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
