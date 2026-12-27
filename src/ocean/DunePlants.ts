import * as THREE from 'three';
import { QualityTier } from '../environment/EnvironmentState';
import { getBeachMeshHeightCPU, createBeachHeightCache, duneTrail } from './CoastLayout';
import light from '../shaders/lighting.glsl';
import clouds from '../shaders/cloudMap.glsl';
import shadowGlsl from '../shaders/duneShadow.glsl';
import vertexShader from '../shaders/dunes.vert.glsl';
import fragment from '../shaders/dunes.frag.glsl';

type Random = () => number;
const tau = 2*Math.PI;
const V = THREE.Vector3;

// Build one tuft or shrub in local coordinates. Each strip is a tapered
// grass blade, a reed head, a twig or a leaf with a curved centre line.
function specimen(shrub:boolean, random:Random) {
  const pos:number[]=[], traits:number[]=[], indices:number[]=[];
  function strip(root:THREE.Vector3, axis:THREE.Vector3, bend:THREE.Vector3,
                 angle:number, width:number, kind:number, color:number, steps:number) {
    const first = pos.length/3;
    for(let i=0;i<=steps;i++){
      const t=i/steps, a=angle+.52*t;
      const w=width*(kind===0?1.-.98*t*t:kind===2?1.-.64*t:kind===4?1.-.28*t:.08+.92*Math.sin(Math.PI*t));
      for(const side of [-1,1]){
        pos.push(root.x+axis.x*t+bend.x*t*t+w*side*Math.cos(a),
          root.y+axis.y*t+bend.y*t*t+w*side*.29,
          root.z+axis.z*t+bend.z*t*t+w*side*Math.sin(a));
        traits.push(kind,t,color,side);
      }
      const k=first+i*2;
      if(i) indices.push(k-2,k-1,k,k,k-1,k+1);
    }
  }
  if(!shrub){
    for(let i=0;i<67;i++){
      const a=random()*tau, x=Math.cos(a), z=Math.sin(a), spread=random();
      const h=.45+.47*random()-.17*spread, d=.09+.36*spread;
      const root=new V(x*spread*.145,-.042,z*spread*.145);
      const head=i%19===0;
      const axis=new V(x*d*.29,head?1.+random()*.26:h,z*d*.29);
      const bend=new V(x*d,-(head ? .04:.36*spread)*h,z*d).multiplyScalar(head ? .34:1);
      strip(root,axis,bend,a+1.57+random()-.5,head ? .005:.006+.009*random(),head?4:0,random(),4);
      if(head)strip(root.add(axis).add(bend),new V(x*.035,.14,z*.035),new V(),a+1.57,.012,1,random(),3);
    }
  } else {
    // Fan out from a buried woody crown. Opposed leaf pairs grow along
    // secondary shoots rather than filling a sphere with random leaves.
    for(let i=0;i<15;i++){
      const a=i*2.4, radius=.36+.5*random(), height=1.4-.84*radius+.24*random();
      const axis=new V(Math.cos(a)*radius,height,Math.sin(a)*radius);
      strip(new V(0,-.08,0),axis,new V(),a+1.5,.023,2,random(),2);
      for(let j=0;j<9;j++){
        const base=axis.clone().multiplyScalar(.28+j*.082);
        const theta=2.4*j+a, dir=new V(Math.cos(theta)*.32,.19+.21*random(),Math.sin(theta)*.32);
        strip(base,dir,new V(),theta+1.57,.009,2,random(),1);
        const hue=random();
        for(let k=0;k<12;k++){
          const origin=base.clone().addScaledVector(dir,.1+.9*k/12);
          const b=theta+k*2.4, len=.075+.095*random();
          const leaf=new V(Math.cos(b)*len,len*(.16+random()),Math.sin(b)*len);
          strip(origin,leaf,new V(0,-.045,0),b+1.57,.023+random()*.031,3,hue*.55+.45*random(),3);
        }
      }
    }
  }
  const geo=new THREE.InstancedBufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('trait',new THREE.Float32BufferAttribute(traits,4));
  geo.setIndex(indices);
  return geo;
}

export class DunePlants {
  readonly group=new THREE.Group();
  readonly footprint:THREE.CanvasTexture;
  private readonly material:THREE.ShaderMaterial;
  private readonly casters = new THREE.Scene();
  private readonly sunCamera = new THREE.OrthographicCamera(-20,20,6,-6,.1,70);
  private readonly shadow = new THREE.WebGLRenderTarget(2048,768,{
    depthTexture:new THREE.DepthTexture(2048,768,THREE.UnsignedIntType)
  });
  private readonly depthMaterial:THREE.ShaderMaterial;
  private readonly batches:THREE.InstancedBufferGeometry[]=[];

  constructor(shared:THREE.ShaderMaterial['uniforms'], tier:QualityTier) {
    let seed=6153;
    const rnd=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
    // Red stores grass coverage, green stores shrub coverage. Keep the
    // footprint even at low quality, where it replaces the dynamic shadow map.
    const map=document.createElement('canvas');
    map.width=1536; map.height=640;
    const ctx=map.getContext('2d')!;
    ctx.fillStyle='black'; ctx.fillRect(0,0,map.width,map.height);
    ctx.globalCompositeOperation='lighter';
    const cache=createBeachHeightCache();
    this.material=new THREE.ShaderMaterial({
      uniforms:shared,vertexShader,fragmentShader:[light,clouds,shadowGlsl,fragment].join('\n'),side:THREE.DoubleSide
    });
    shared.uShadowVP={value:new THREE.Matrix4()};
    shared.uDuneDepth={value:null};
    shared.uCast={value:0};
    this.depthMaterial=new THREE.ShaderMaterial({
      vertexShader, uniforms:shared,fragmentShader:'void main(){gl_FragColor=vec4(1.);}',
      side:THREE.DoubleSide,colorWrite:false
    });
    const data:number[][]=[[],[]];
    function plant(x:number,z:number,size:number,bush:boolean) {
      const y=getBeachMeshHeightCPU(x,z,cache);
      const row=[x,y,z,size,rnd()*tau,rnd()];
      data[+bush].push(...row);
      const u=(24+x)*32,v=(z-8)*32,r=size*(bush?38:14);
      const gradient=ctx.createRadialGradient(u,v,0,u,v,r);
      gradient.addColorStop(0,bush?'#00cd00':'#b30000');
      gradient.addColorStop(.54,bush?'#008400':'#510000');
      gradient.addColorStop(1,'black');
      ctx.fillStyle=gradient;ctx.fillRect(u-r,v-r,r*2,r*2);
    }
    // Irregular colonies leave a winding strip of exposed sand.
    for(let i=0;i<540;i++){
      const cx=rnd()*42-21,cz=11.6+rnd()*14.5;
      const scale=.34+rnd()*.48;
      for(let j=0;j<13;j++){
        const x=cx+(rnd()-.5)*1.7,z=cz+(rnd()-.5)*1.27;
        const edge=Math.abs(x-duneTrail(z))-.92-.21*Math.sin(z*2.5);
        if(edge<0 || z<11.5+.65*Math.sin(x*.79))continue;
        plant(x,z,scale*(.55+.61*rnd())*Math.min(1,.35+edge),false);
      }
    }
    for(let i=0;i<115;i++){
      const x=rnd()*40-20,z=12.4+rnd()*13;
      if(Math.abs(x-duneTrail(z))<2.3 || Math.abs(x)<5)continue;
      plant(x,z,.42+rnd()*.75,true);
    }
    for(const [x,z,s] of [[-2.8,16,.99],[-3.6,15,.7],[2.9,16.6,1.07],[3.6,15.6,.8],
      [-4.4,12.8,.54],[4.2,13.1,.68],[-2,19,.74],[2.6,20,.95]]){
      plant(x,z,s,true);
    }
    this.footprint=new THREE.CanvasTexture(map);
    this.footprint.flipY=false;
    for(const bush of [false,true]){
      const template=specimen(bush,rnd);
      // Cull per dune patch. All patches of a species share the strip buffers.
      const tiles=new Map<number,number[]>();
      const points=data[+bush];
      for(let i=0;i<points.length;i+=6){
        const key=Math.floor(points[i]/6)+16*Math.floor(points[i+2]/5);
        if(!tiles.has(key))tiles.set(key,[]);
        tiles.get(key)!.push(...points.slice(i,i+6));
      }
      for(const tile of tiles.values()){
        const geo=new THREE.InstancedBufferGeometry();
        geo.setIndex(template.index);
        geo.setAttribute('position',template.getAttribute('position'));
        geo.setAttribute('trait',template.getAttribute('trait'));
        const attr=new THREE.InstancedInterleavedBuffer(new Float32Array(tile),6);
        geo.setAttribute('origin',new THREE.InterleavedBufferAttribute(attr,4,0));
        geo.setAttribute('variety',new THREE.InterleavedBufferAttribute(attr,2,4));
        geo.instanceCount=attr.count;
        const box=new THREE.Box3();
        for(let i=0;i<tile.length;i+=6)box.expandByPoint(new V().fromArray(tile,i));
        geo.boundingSphere=box.getBoundingSphere(new THREE.Sphere());
        geo.boundingSphere.radius+=1.95;
        this.batches.push(geo);
        this.group.add(new THREE.Mesh(geo,this.material));
        this.casters.add(new THREE.Mesh(geo,this.depthMaterial));
      }
    }
    this.quality(tier);
  }
  shade(renderer:THREE.WebGLRenderer,sun:THREE.Vector3,enabled:boolean){
    const u=this.material.uniforms;
    u.uCast.value=0;
    if(!enabled || !this.group.visible)return;
    const camera=this.sunCamera;
    camera.position.set(0,2.6,17).addScaledVector(sun,34);
    camera.lookAt(0,2.6,17);
    camera.updateMatrixWorld();
    u.uShadowVP.value.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    const prev=renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(this.shadow);
      renderer.clear();
      renderer.render(this.casters,camera);
    } finally {renderer.setRenderTarget(prev);}
    u.uDuneDepth.value=this.shadow.depthTexture;
    u.uCast.value=1;
  }
  quality(tier:QualityTier){
    const fraction=tier==='high' ? 1 : tier==='medium' ? .68 : .4;
    for(const geo of this.batches){
      // Drop complete blades or whole primary branches, never half a strip.
      const bush=geo.getAttribute('position').count>1000;
      const count=bush ? Math.ceil(15*fraction) : Math.ceil(67*fraction);
      const triangles=bush ? count*(4+9*(2+12*6)) : count*8+6*Math.ceil(count/19);
      geo.setDrawRange(0,triangles*3);
    }
  }
  dispose(){
    this.footprint.dispose();
    this.material.dispose();
    this.shadow.dispose();
    this.depthMaterial.dispose();
    for(const g of this.batches)g.dispose();
  }
}

