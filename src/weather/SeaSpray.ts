import * as THREE from 'three';
import { EnvironmentState } from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import noise from '../shaders/noise.glsl';
import breakers from '../shaders/breakers.glsl';
import waves from '../shaders/waves.glsl';
import { MAX_GERSTNER_WAVES } from '../ocean/WaveSpectrum';

// Slot phases do not depend on instantaneous wind speed. Each slot stores
// the displaced XYZ at emission so a passing crest cannot drag a jet upwards.
const timing = /* glsl */ `
  uniform float uTime;
  float phase(vec2 id) { return fract(dot(id,vec2(.754877666,.569840296))); }
  float clockRate(vec2 id) { return .94+.32*fract(dot(id,vec2(.217,.643))); }
`;

const emit = /* glsl */ `
  uniform sampler2D uPrevious,uFoamHistoryTex;
  uniform vec2 uFoamFieldOrigin;
  uniform float uFoamFieldSize,uDelta,uCold;
  uniform vec3 uCameraPos;
  void main(){
    ivec2 id=ivec2(gl_FragCoord.xy);
    vec2 key=vec2(id);
    float tick=uTime*clockRate(key)+phase(key);
    if(fract(tick)>=uDelta*clockRate(key)){
      gl_FragColor=uCold>.5?vec4(0.):texelFetch(uPrevious,id,0);
      return;
    }
    gl_FragColor=vec4(0.);
    vec2 samplePoint=hash22(key+floor(tick)*vec2(.317,1.345));
    float range=6.+samplePoint.y*64.;
    vec2 q=vec2((samplePoint.x-.5)*(28.+range*1.48),-range);
    vec2 hist=texture2D(uFoamHistoryTex,(q-uFoamFieldOrigin)/uFoamFieldSize).rg;
    float fresh=smoothstep(.15,.68,hist.r)*smoothstep(.47,.91,hist.g);
    if(fresh<.03)return;
    WaveSample wave=evaluateOceanWaves(q,uTime,length(q-uCameraPos.xz));
    float crest=smoothstep(.14,.43,wave.displacement.y/max(.3,uWaveHeight));
    float fold=smoothstep(.055,.35,1.-wave.jacobian+.65*wave.curvature);
    gl_FragColor=vec4(vec3(q.x,0.,q.y)+wave.displacement,fresh*crest*fold);
  }
`;

const vertex = /* glsl */ `
  uniform sampler2D uLaunch;
  uniform vec2 uWindDir;
  uniform vec3 uCameraPos;
  uniform float uWindSpeed,uSprayIntensity;
  varying vec4 vPuff;
  varying float vSeed;
  void main(){
    int slot=gl_InstanceID/2;
    ivec2 id=ivec2(slot%128,slot/128);
    vec4 launch=texelFetch(uLaunch,id,0);
    if(launch.w<.015){gl_Position=vec4(2.,2.,2.,1.);return;}
    vec2 key=vec2(id);
    float rate=clockRate(key);
    float t=fract(uTime*rate+phase(key));
    float seed=fract(dot(key,vec2(.1217,.3681)));
    float mist=float(gl_InstanceID%2);
    float age=t/rate;
    float wind=smoothstep(9.,22.,uWindSpeed);
    float vy=1.61+1.53*seed+.75*wind;
    float lift=age*(vy-4.905*age);
    float height=mix(lift,age*(.93+seed*.62-.53*age),mist);
    vec2 side=vec2(-uWindDir.y,uWindDir.x);
    vec2 drift=uWindDir*(age*uWindSpeed*(.085+.11*age+.06*mist))+side*(seed-.5)*age;
    vec3 center=launch.xyz+vec3(drift.x,height,drift.y);
    vec3 ray=uCameraPos-center;
    float dist=length(ray);
    vec3 right=normalize(cross(vec3(0,1,0),ray));
    vec3 up=cross(normalize(ray),right);
    float scale=(.72+.58*seed)*(.68+.38*wind);
    vec2 extent=mix(vec2(.38+t*.73,.35+.39*t),vec2(.86+2.24*t,.39+.95*t),mist)*scale;
    vec3 p=center+right*(position.x*extent.x)+up*(position.y*extent.y);
    p.xz+=uWindDir*position.y*extent.y*(.52+.37*t);
    float fade=smoothstep(.0,.15+mist*.11,t)*(1.-smoothstep(.24+.11*mist,.94,t));
    fade*=smoothstep(3.,9.,dist)*(1.-smoothstep(48.,85.,dist));
    float alpha=launch.w*fade*clamp(uSprayIntensity,0.,1.25)*mix(.39,.082,mist);
    vPuff=vec4(uv*2.-1.,alpha,mist);
    vSeed=seed*48.+t;
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uColorTempTint;
  uniform vec3 uSunDir;
  uniform float uCloudCoverage,uLightningFlash,uSunIntensity;
  varying vec4 vPuff;
  varying float vSeed;
  void main(){
    vec2 p=vPuff.xy;
    float r=dot(p,p);
    if(r>1.)discard;
    float n=valueNoise2D(p*vec2(4.,2.)+vSeed);
    float fine=valueNoise2D(p*vec2(13.,7.)-vSeed);
    float edge=smoothstep(.0,.79,1.-r+.6*(n-.5));
    float alpha=vPuff.z>.5 ? (1.-r)*(.37+.63*n) : smoothstep(.28,.8,fine*.74+n*.54);
    alpha*=vPuff.b*edge;
    if(alpha<.001)discard;
    float light=mix(.85,.27,smoothstep(.42,1.,uCloudCoverage));
    vec3 color=vec3(.72,.83,.94)*light*(.83+.17*min(1.5,uSunIntensity))*uColorTempTint;
    color*=mix(vec3(.03,.05,.08),vec3(1.),smoothstep(-.13,.13,uSunDir.y));
    gl_FragColor=vec4(color+vec3(.65,.8,1.)*uLightningFlash,alpha);
  }
`;

function target(){
  return new THREE.WebGLRenderTarget(128,64,{type:THREE.HalfFloatType,
    minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter,depthBuffer:false});
}

export class SeaSpray {
  private front=target();
  private back=target();
  private readonly camera=new THREE.Camera();
  private readonly pass:THREE.Mesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  readonly mesh:THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>;
  private cold=true;
  get memoryBytes(){return this.allocated?128*64*8*2:0;}
  private allocated=false;

  constructor(profile:QualityProfile,private readonly supportsFloat:boolean,
              shared:THREE.ShaderMaterial['uniforms']){
    const update=new THREE.ShaderMaterial({
      uniforms:{...shared,uPrevious:{value:null},uDelta:{value:0},uCold:{value:1}},
      vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader:[`#define MAX_WAVES ${MAX_GERSTNER_WAVES}`,noise,breakers,waves,timing,emit].join('\n'),
      depthTest:false,depthWrite:false
    });
    this.pass=new THREE.Mesh(new THREE.PlaneGeometry(2,2),update);
    this.pass.frustumCulled=false;
    const geometry=new THREE.InstancedBufferGeometry();
    const quad=new THREE.PlaneGeometry();
    geometry.index=quad.index;
    geometry.attributes=quad.attributes;
    const material=new THREE.ShaderMaterial({
      uniforms:{...shared,uLaunch:{value:null},uSprayIntensity:{value:0}},
      vertexShader:timing+vertex,fragmentShader:noise+fragment,transparent:true,depthWrite:false
    });
    this.mesh=new THREE.Mesh(geometry,material);
    this.mesh.renderOrder=5;
    this.mesh.frustumCulled=false;
    this.applyQuality(profile);
  }
  applyQuality(profile:QualityProfile){
    this.mesh.geometry.instanceCount=profile.sprayCount*2;
    this.reset();
  }
  reset(){this.cold=true;this.mesh.visible=false;}
  update(renderer:THREE.WebGLRenderer,state:EnvironmentState,dt:number){
    if(!this.supportsFloat||!this.mesh.geometry.instanceCount||!state.enableMacroWave||
       !state.enableFoam||state.sprayIntensity<.2||state.windSpeed<8){
      this.reset();
      return;
    }
    if(dt>0){
      const u=this.pass.material.uniforms;
      u.uPrevious.value=this.front.texture;
      u.uDelta.value=dt;
      u.uCold.value=Number(this.cold);
      const previous=renderer.getRenderTarget();
      try{
        renderer.setRenderTarget(this.back);
        renderer.render(this.pass,this.camera);
      }finally{renderer.setRenderTarget(previous);}
      [this.front,this.back]=[this.back,this.front];
      this.cold=false;
      this.allocated=true;
    }
    this.mesh.visible=!this.cold&&state.debugView===0;
    this.mesh.material.uniforms.uLaunch.value=this.front.texture;
    this.mesh.material.uniforms.uSprayIntensity.value=state.sprayIntensity;
  }
  dispose(){
    this.front.dispose();this.back.dispose();
    this.mesh.geometry.dispose();this.mesh.material.dispose();
    this.pass.geometry.dispose();this.pass.material.dispose();
  }
}
