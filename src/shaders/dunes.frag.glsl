varying vec3 vWorld;
varying vec4 vTrait;
varying float vOcclusion;
uniform vec3 uCameraPos,uSunDir,uColorTempTint,uLightningDir;
uniform float uSunIntensity,uCloudBase,uSkyTurbidity,uCloudCoverage,uCloudDensity;
uniform float uFogDensity,uRainIntensity,uVisibility,uLightningFlash;
uniform sampler2D uCloudMap;

void main(){
  vec3 n=normalize(cross(dFdx(vWorld),dFdy(vWorld)));
  vec3 view=normalize(uCameraPos-vWorld);
  float h=vTrait.y, hue=vTrait.z;
  vec3 leaf=mix(vec3(.045,.069,.021),vec3(.21,.285,.096),hue);
  vec3 grass=mix(vec3(.084,.105,.024),vec3(.37,.34,.096),hue);
  grass=mix(grass,vec3(.58,.409,.17),smoothstep(.57,.92,hue+.14*h));
  vec3 albedo=(vTrait.x<.5||vTrait.x>3.5)?grass:vTrait.x<1.5?vec3(.64,.45,.2):
              vTrait.x<2.5?vec3(.109,.065,.033):leaf;
  albedo*=.88+.12*abs(vTrait.w)+.09*exp(-abs(vTrait.w)*16.);
  if(abs(vTrait.x-3.)<.1){
    float vein=abs(vTrait.w);
    float ribs=pow(max(0.,cos(h*49.-vein*6.)),8.);
    albedo*=vec3(.69,.86,.94)*(.86+.15*ribs+.34*exp(-vein*17.)+.18*h);
    n=normalize(n+vec3(.16*vTrait.w,.23*vein,.12*(h-.5)));
  }
  float trans=pow(max(0.,dot(-view,uSunDir)),3.);
  float sunVis=cloudSunVisibility(uCloudMap,vWorld.xz,uSunDir,uCloudBase,uCloudCoverage,uCloudDensity);
  vec3 sun=computeSunColor(uSunDir,uSkyTurbidity)*uSunIntensity*sunVis*uColorTempTint;
  vec3 ambient=cloudySky(uCloudMap,vec3(.24,.86,-.48),vec3(.22,.32,.46)*uColorTempTint,6.);
  float shade=.21+.79*vOcclusion;
  sun*=1.-.72*duneShadow(vWorld,.045);
  float distanceM=length(uCameraPos-vWorld);
  float blade=1.-step(1.5,vTrait.x)+step(3.5,vTrait.x);
  float narrow=blade*smoothstep(1.7,9.,distanceM);
  float incidence=mix(abs(dot(n,uSunDir)),.39,narrow*.72);
  // Matte seed heads and broader reed highlights reduce subpixel sparkle.
  float head=1.-step(.5,abs(vTrait.x-1.));
  albedo*=1.-.31*head-.13*narrow;
  vec3 direct=sun*(.12+.48*incidence+.34*trans*vec3(1.,.94,.46));
  vec3 diffuse=mix(ambient,vec3(.23,.22,.18)*uColorTempTint,.38)
    *(.63+.37*abs(n.y));
  vec3 col=albedo*(diffuse+direct+vec3(.57,.68,.94)*uLightningFlash)*shade*(1.-.29*uRainIntensity);
  float shine=pow(abs(dot(n,normalize(view+uSunDir))),22.);
  col+=sun*shine*(.034+.09*uRainIntensity)*shade*(1.-.82*narrow);
  col=applyAtmosphereFog(col,distanceM,vWorld.y,-view,uSunDir,
      uVisibility,uFogDensity,uRainIntensity,uSkyTurbidity,uCloudCoverage,uCloudDensity,
      uSunIntensity,uColorTempTint,uLightningFlash,uLightningDir);
  gl_FragColor=vec4(col,1.);
}
