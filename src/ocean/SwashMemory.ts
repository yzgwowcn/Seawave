import * as THREE from 'three';
import { COAST_BOUNDS, createBeachHeightCache, getBeachMeshHeightCPU } from './CoastLayout';

const W = 512, H = 128;
const region = new THREE.Vector4(COAST_BOUNDS.minX,4,COAST_BOUNDS.sizeX,5);

// R film, G + A coarse/fine moisture (8-bit G alone stalls at high FPS),
// B inundation. Do not advect moisture: it belongs to the sand grains.
const fragmentShader = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uSurface,uOld,uBed;
  uniform vec4 uRegion,uCoast;
  uniform float uDt,uPacked,uReset;
  void main(){
    vec2 p=uRegion.xy+vUv*uRegion.zw;
    vec4 surface=texture2D(uSurface,(p-uCoast.xy)/uCoast.zw);
    float eta=mix(surface.r,(surface.r-.5)*6.,uPacked);
    float floorY=texture2D(uBed,vUv).r;
    float flood=smoothstep(-.006,.012,eta-floorY)*surface.a;
    vec4 prev=texture2D(uOld,vUv)*(1.-uReset);
    float channel=.5+.5*sin(6.3*p.x+sin(3.2*p.y+2.*p.x)+.8*sin(2.6*p.x));
    float pool=smoothstep(.16,.94,channel*.72+.28*sin(3.7*p.y+p.x)*.5+.14);
    // Semi-Lagrangian drainage, from the higher adjacent sand towards the sea.
    vec2 slope=vec2(dFdx(floorY),dFdy(floorY))*vec2(512.,128.)/uRegion.zw;
    vec2 up=clamp(slope*vec2(.9,1.6),vec2(-.4),vec2(.4));
    float incoming=texture2D(uOld,vUv+up*(.4+pool)*uDt/uRegion.zw).r*(1.-uReset);
    float residual=mix(prev.r,incoming,.44);
    float film=max(flood,max(0.,residual-uDt/mix(.70,1.94,pool)));
    float wet=max(flood,max(0.,prev.g+prev.a/255.-uDt/mix(9.,24.,pool)));
    float q=floor(wet*255.);
    gl_FragColor=vec4(film,q/255.,flood,wet*255.-q);
  }
`;

export class SwashMemory {
  readonly region = region;
  get memoryBytes(){return this.cold ? 0 : W*H*12;}
  private readonly bed: THREE.DataTexture;
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  private readonly camera = new THREE.Camera();
  private front = new THREE.WebGLRenderTarget(W,H,{depthBuffer:false});
  private back = this.front.clone();
  private cold = true;
  private pending = 0;
  constructor(){
    const elevation=new Float32Array(W*H),cache=createBeachHeightCache();
    for(let j=0;j<H;j++) for(let i=0;i<W;i++){
      elevation[j*W+i]=getBeachMeshHeightCPU(region.x+(i+.5)*region.z/W,region.y+(j+.5)*region.w/H,cache);
    }
    this.bed=new THREE.DataTexture(elevation,W,H,THREE.RedFormat,THREE.FloatType);
    this.bed.needsUpdate=true;
    const material=new THREE.ShaderMaterial({
      uniforms:{
        uSurface:{value:null},uOld:{value:null},uBed:{value:this.bed},uDt:{value:0},
        uReset:{value:1},uPacked:{value:0},uRegion:{value:region},
        uCoast:{value:new THREE.Vector4(COAST_BOUNDS.minX,COAST_BOUNDS.minZ,COAST_BOUNDS.sizeX,COAST_BOUNDS.sizeZ)}
      },
      vertexShader:'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader,depthTest:false,depthWrite:false
    });
    this.quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);
    this.quad.frustumCulled=false;
  }
  reset(){this.cold=true;this.pending=0;}
  update(renderer: THREE.WebGLRenderer,surface: THREE.Texture,encoded:number,dt:number){
    // A 30 Hz clock avoids repeated sub-texel resampling and byte rounding at
    // 120+ FPS. Use one longer step after a dropped frame and keep the remainder.
    this.pending+=Math.max(0,dt);
    const ticks=Math.floor(this.pending*30+1e-6);
    if(!ticks && !this.cold)return this.front.texture;
    const interval=ticks/30;
    this.pending=Math.max(0,this.pending-interval);
    const u=this.quad.material.uniforms;
    u.uSurface.value=surface;
    u.uPacked.value=encoded;
    u.uOld.value=this.front.texture;
    u.uDt.value=interval;
    u.uReset.value=Number(this.cold);
    const previous=renderer.getRenderTarget();
    renderer.setRenderTarget(this.back);
    renderer.render(this.quad,this.camera);
    renderer.setRenderTarget(previous);
    [this.front,this.back]=[this.back,this.front];
    this.cold=false;
    return this.front.texture;
  }
  dispose(){
    this.bed.dispose();
    this.front.dispose();
    this.back.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
