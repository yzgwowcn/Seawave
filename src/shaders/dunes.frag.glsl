varying vec3 vWorld,vNormal;
varying vec4 vTrait;
varying float vOcclusion;
uniform int uDebugView;
uniform vec3 uCameraPos,uSunDir,uColorTempTint,uLightningDir;
uniform float uSunIntensity,uCloudBase,uSkyTurbidity,uCloudCoverage,uCloudDensity;
uniform float uFogDensity,uRainIntensity,uVisibility,uLightningFlash;
uniform sampler2D uCloudMap;

void main(){
  vec3 view=normalize(uCameraPos-vWorld);
  float distanceM=length(uCameraPos-vWorld);
  float kind=floor(vTrait.x+.5),h=vTrait.y,hue=vTrait.z,u=vTrait.w;
  float edge=abs(u);
  float footprint=fwidth(u);
  float nearDetail=1.-smoothstep(.09,.55,footprint);
  vec3 n=normalize(vNormal);
  if(dot(n,view)<0.)n=-n;
  bool leaf=kind==3.||kind==5.;
  bool wood=kind==2.;
  vec3 albedo;
  if(leaf){
    float mid=exp(-edge*24.);
    float phase=(h-.22*edge+.065*edge*edge)*(44.+10.*hue);
    float vein=pow(max(0.,cos(phase)),12.)*(1.-edge);
    float mottling=sin(phase*1.6+u*8.)*sin(phase*.48-u*13.);
    float wax=smoothstep(.73,1.,edge);
    vec3 green=mix(vec3(.019,.059,.028),vec3(.122,.236,.081),hue);
    albedo=kind==5. ? mix(vec3(.034,.103,.068),vec3(.177,.264,.107),hue):green;
    albedo=mix(albedo,vec3(.281,.15,.065),smoothstep(.85,1.07,hue+.12*h)*(.25+.7*wax));
    albedo*=(.84+.24*h)+nearDetail*(.11*mottling+.22*vein+.46*mid+.15*wax);
    n=normalize(n+nearDetail*vec3(.052*vein,.06*mottling,.035*mid));
  }else if(wood){
    albedo=mix(vec3(.056,.035,.021),vec3(.147,.101,.062),hue)*(.88+.19*cos(u*15.+h*3.));
  }else{
    float straw=kind==6.||kind==1.?1.:smoothstep(.47,.87,hue+.12*h);
    vec3 living=mix(vec3(.052,.098,.024),vec3(.271,.285,.064),hue);
    albedo=mix(living,mix(vec3(.26,.16,.068),vec3(.62,.48,.215),hue),straw);
    if(kind==1.)albedo*=1.17;
    float fibre=sin(u*25.+sin(h*4.))*.07+sin(u*8.)*.077;
    albedo*=.84+.17*h+nearDetail*(fibre+.26*exp(-edge*13.));
  }
  float sunVis=cloudSunVisibility(uCloudMap,vWorld.xz,uSunDir,uCloudBase,uCloudCoverage,uCloudDensity);
  if(uDebugView==50) {
    gl_FragColor=vec4(vec3(sunVis*smoothstep(-.00465,.00465,uSunDir.y)),1.);
    return;
  }
  vec3 sun=computeSunColor(uSunDir,uSkyTurbidity)*uSunIntensity*sunVis*uColorTempTint;
  vec3 ambientTint=skyFill(uSunDir.y)*uColorTempTint;
  vec3 sky=cloudySky(uCloudMap,vec3(.24,.86,-.48),vec3(.22,.32,.46)*ambientTint,6.);
  float shade=.29+.71*vOcclusion;
  sun*=1.-.76*duneShadow(vWorld,.028);
  float incidence=dot(n,uSunDir);
  float distant=leaf?smoothstep(4.,15.,distanceM):smoothstep(1.2,7.,distanceM);
  float rim=pow(max(0.,dot(-view,uSunDir)),4.);
  float trans=wood?0.:max(0.,-incidence)*(.35+.34*rim)+.2*rim;
  vec3 direct=sun*(.085+mix(.56*max(0.,incidence),.17,distant)+
    mix(trans,.13+.14*rim,distant)*vec3(1.,.96,.69));
  // Ground bounce and a cool sky fill keep leaf undersides legible in storms.
  vec3 fill=mix(vec3(.22,.175,.121)*ambientTint,sky,.56+.28*n.y);
  float rain=clamp(uRainIntensity,0.,1.);
  vec3 col=albedo*(fill+direct+vec3(.56,.66,.94)*uLightningFlash)*shade*(1.-.21*rain);
  vec3 halfDir=normalize(view+uSunDir);
  float gloss=pow(max(0.,dot(n,halfDir)),leaf?mix(27.,54.,rain):15.);
  float fresnel=pow(1.-clamp(dot(n,view),0.,1.),4.);
  float coat=leaf?.038+.102*rain:wood?.006:.014+.028*rain;
  col+=coat*shade*(sun*gloss*(1.-.85*distant)+sky*(.08+.53*fresnel));
  if(leaf && rain>.025 && nearDetail>.0){
    // Local droplets follow the leaf coordinates as the twig moves.
    vec2 grid=vec2(u*4.5,h*17.)+hue*31.;
    vec2 cell=floor(grid);
    float seed=fract(sin(dot(cell,vec2(18.21,39.7)))*243.3);
    vec2 offset=fract(grid)-.5+.24*vec2(seed-.5,fract(seed*7.)-.5);
    float bead=(1.-smoothstep(.12,.22,length(offset)))*smoothstep(.65,.94,seed);
    float glint=1.-smoothstep(.02,.135,length(offset-vec2(-.055,.06)));
    col+=max(sky,vec3(.11,.13,.16)*ambientTint)*rain*nearDetail*bead*(.067+.53*glint);
    col+=sky*rain*shade*(.046+.16*fresnel);
  }
  col=applyAtmosphereFog(col,distanceM,vWorld.y,-view,uSunDir,
      uVisibility,uFogDensity,uRainIntensity,uSkyTurbidity,uCloudCoverage,uCloudDensity,
      uSunIntensity,uColorTempTint,uLightningFlash,uLightningDir);
  gl_FragColor=vec4(col,1.);
}
