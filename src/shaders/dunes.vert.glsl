attribute vec4 origin;
attribute vec2 variety;
attribute vec4 trait;
uniform float uTime;
uniform vec2 uDuneWind;
uniform float uBreeze;
uniform vec3 uCameraPos;
varying vec3 vWorld;
varying vec4 vTrait;
varying float vOcclusion;

void main(){
  float angle=variety.x;
  vec3 p=position*origin.w;
  p.xz=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*p.xz;
  vec3 world=origin.xyz+p;
  // Keep phase continuous when the wind speed changes mid-transition.
  float t=uTime*1.22;
  float fetch=dot(world.xz,uDuneWind);
  float gust=.53+.24*sin(fetch*1.8-t*2.+sin(world.z*1.6))+.14*sin(fetch*3.7-t*3.4);
  float flutter=.105*sin(world.x*12.+world.z*7.-t*5.+angle);
  float strength=(trait.x<1.5||trait.x>3.5) ? .53:.115;
  float bend=max(p.y,0.)*(gust+flutter)*strength*uBreeze;
  world.xz+=uDuneWind*bend;
  world.y-=bend*bend*.44;
  vWorld=world;
  vTrait=vec4(trait.xy,trait.z*.59+variety.y*.30+.11*sin(origin.z*2.+origin.x*.8),trait.w);
  vOcclusion=smoothstep(-.06,(trait.x<1.5||trait.x>3.5) ? .74:1.22,position.y);
  gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
}
