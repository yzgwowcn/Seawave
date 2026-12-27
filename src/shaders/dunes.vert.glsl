attribute vec4 origin;
attribute vec2 variety,groundSlope;
attribute vec4 trait;
uniform float uTime;
uniform vec2 uDuneWind;
uniform float uBreeze;
varying vec3 vWorld,vNormal;
varying vec4 vTrait;
varying float vOcclusion;

void main(){
  float angle=variety.x;
  mat2 rot=mat2(cos(angle),sin(angle),-sin(angle),cos(angle));
  vec3 p=position*origin.w;
  p.xz=rot*p.xz;
  bool bush=trait.x==2.||trait.x==3.||trait.x==5.;
  // A persistent leeward crown, then a broad travelling gust shared by
  // neighbouring plants. Only the outer leaf tips receive independent flutter.
  float h=max(0.,position.y);
  if(bush)p.xz+=vec2(.095,.14)*p.y*h;
  vec3 world=origin.xyz+p;
  world.y+=dot(groundSlope,p.xz);
  float fetch=dot(world.xz,uDuneWind);
  float t=uTime*1.3;
  float gust=.51+.29*sin(fetch*1.26-t*2.+.7*sin(world.z*1.4))
                  +.14*sin(fetch*3.7-t*3.4);
  float flutter=.075*sin(world.x*10.+world.z*8.-t*6.+angle);
  float slope=(gust+flutter)*(bush?.132:.49)*uBreeze;
  float bend=max(0.,p.y)*slope*(.28+.72*min(1.,h));
  float roll=trait.x==3. ? trait.y*flutter*uBreeze:0.;
  world.xz+=uDuneWind*bend;
  world.y+=roll*.32-bend*bend*.48/max(.24,origin.w);
  vNormal=normal;
  vNormal.xz=rot*normal.xz;
  vNormal.y-=dot(vNormal.xz,uDuneWind)*slope+roll;
  vWorld=world;
  float colony=.5+.5*sin(origin.z*1.23+origin.x*.92+sin(origin.z*.84));
  vTrait=vec4(trait.xy,trait.z*.55+variety.y*.22+.23*colony,trait.w);
  vOcclusion=smoothstep(-.06,trait.x==5.?.14:bush?1.18:.69,h);
  gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
}
