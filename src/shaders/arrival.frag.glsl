// Temporary surface during parallel compilation. Shares displacement, shoreline,
// foam history, exposure and sky with the final material (no second simulation).
uniform sampler2D uCloudMap, uRippleDetailTex;

uniform sampler2D uFoamHistoryTex;
uniform vec2 uFoamFieldOrigin;
uniform float uFoamFieldSize;

uniform float uTime,uSkyTurbidity,uCloudCoverage,uCloudDensity,uSunIntensity,uFogDensity,uLightningFlash;
uniform vec3 uCameraPos,uSunDir,uLightningDir,uColorTempTint,uWaterScattering;
varying vec3 vWorldPos, vMacroNormal;
varying vec2 vRestXZ;
varying float vCamDist;
void main(){
  float depth=vWorldPos.y-getSeabedHeight(vWorldPos.xz);
  if(depth<-.018)discard;
  vec2 slope=texture2D(uRippleDetailTex,vRestXZ*.54-vec2(.025,.25)*uTime).rg-.5;
  slope+=texture2D(uRippleDetailTex,vRestXZ.yx*1.23+vec2(.19,.06)*uTime).ba-.5;
  vec3 n=normalize(vMacroNormal+vec3(slope.x,0.,slope.y)*(.21/(1.+.014*vCamDist)));
  vec3 view=normalize(uCameraPos-vWorldPos);
  vec3 r=reflect(-view,n);
  r.y=abs(r.y);
  vec3 sky=computeSkyRadiance(r,uSunDir,uSkyTurbidity,uCloudCoverage,uCloudDensity,
    uSunIntensity,uFogDensity,uColorTempTint,uLightningFlash,uLightningDir);
  sky=cloudySky(uCloudMap,r,sky,2.);
  vec3 sun=computeSunColor(uSunDir,uSkyTurbidity)*uSunIntensity;
  vec3 light=skyFill(uSunDir.y)*.6+sun*max(0.,dot(n,uSunDir))*.53;
  vec3 water=mix(vec3(.084,.32,.29),uWaterScattering,smoothstep(0.,3.4,depth))*light;
  vec3 color=mix(water,sky,fresnelWater(clamp(dot(n,view),0.,1.)));
  color+=sun*pow(max(0.,dot(r,uSunDir)),650.)*2.;
  vec2 uv=(vRestXZ-uFoamFieldOrigin)/uFoamFieldSize;
  vec3 hist=texture2D(uFoamHistoryTex,clamp(uv,.001,.999)).rgb;
  float foam=dot(hist,vec3(1.,.58,.22))*smoothstep(.0,.05,.5-max(abs(uv.x-.5),abs(uv.y-.5)));
  foam+=.5*(1.-smoothstep(.015,.14,depth+.13*slope.x));
  gl_FragColor=vec4(mix(color,light*.85,clamp(foam,0.,1.)),smoothstep(-.018,.055,depth));
}
