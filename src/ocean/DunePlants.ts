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

// All levels share attachment points, vertex buffers and wind deformation.
// Level 0 retains the leaf midrib and awns. Coarser levels skip interior rows.
const enum Species { Reed, Shrub, Runner, Straw }
const enum Part { Blade, Seed, Wood, Leaf, Stem, Succulent, Dry }
type Range = {start:number,count:number};
function specimen(species:Species, random:Random) {
  const pos:number[]=[], traits:number[]=[], levels:number[][]=[[],[],[]];
  const dir=(angle:number,d:number,h:number)=>new V(Math.cos(angle)*d,h,Math.sin(angle)*d);
  function strip(root:THREE.Vector3, axis:THREE.Vector3, bend:THREE.Vector3,
                 angle:number, width:number, kind:Part, color:number, steps:number,
                 lastLevel=2) {
    const leaf=kind===Part.Leaf||kind===Part.Succulent;
    const first=pos.length/3, stride=leaf?3:2;
    const roll=leaf?(random()-.5)*1.15:.24;
    const twist=(random()-.47)*(leaf?.92:1.84);
    for(let i=0;i<=steps;i++){
      const t=i/steps, a=angle+twist*t;
      const shape=kind===Part.Wood ? 1.-.86*t : kind===Part.Stem ? 1.-.46*t :
        leaf||kind===Part.Seed ? .025+.975*Math.pow(Math.sin(Math.PI*t),.78)*(1.09-.18*t)
        : Math.pow(1.-t,.72)*(.89+.42*t)+.005;
      const w=width*shape;
      for(let j=0;j<stride;j++){
        const side=2*j/(stride-1)-1;
        const dy=roll*side+(leaf ? Math.abs(side)*(.26-.42*t):0.);
        pos.push(root.x+axis.x*t+bend.x*t*t+w*side*Math.cos(a),
                 root.y+axis.y*t+bend.y*t*t+w*dy,
                 root.z+axis.z*t+bend.z*t*t+w*side*Math.sin(a));
        traits.push(kind,t,color,side);
      }
    }
    for(let level=0;level<=lastLevel;level++){
      const step=steps===6 ? [1,2,3][level]:1;
      const across=leaf&&level===0?1:stride-1;
      for(let i=0;i<steps;i+=step)for(let j=0;j<stride-1;j+=across){
        const k=first+i*stride+j, next=k+step*stride;
        levels[level].push(k,k+across,next,next,k+across,next+across);
      }
    }
  }
  if(species===Species.Reed||species===Species.Straw){
    const dry=species===Species.Straw;
    for(let i=0;i<(dry?30:52);i++){
      const a=random()*tau, spread=random(), d=.08+.36*spread;
      const h=(.5+.46*random()-.2*spread)*(dry?.52:1);
      const root=dir(a,spread*.12,-.048);
      const head=!dry&&i%20===0;
      const axis=dir(a,d*.3,head?.95+random()*.28:h);
      const bend=dir(a,d*(head?.4:1),head?-.04:-h*spread*(.28+.6*random()));
      const hue=random();
      strip(root,axis,bend,a+1.57+random()-.5,head?.0053:.0055+.008*random(),
        head?Part.Stem:dry?Part.Dry:Part.Blade,hue,6,head||i%3?2:1);
      if(head){
        const base=root.add(axis).add(bend);
        const plume=dir(a,.032,.11+.076*random());
        strip(base,plume,new V(),a+1.57,.007,Part.Seed,hue,2);
        for(let k=0;k<10;k++){
          const b=a+k*2.4, t=k*.084;
          const seed=base.clone().addScaledVector(plume,t);
          const tuft=dir(b,.011+.009*(1-t),.037+.021*random()).addScaledVector(plume,.08);
          strip(seed,tuft,dir(a,.009,.0),b+1.57,.0053,Part.Seed,random(),2,k%2?0:1);
          strip(seed.clone().addScaledVector(tuft,.7),tuft.clone().multiplyScalar(.97),
            dir(a,.011,0),b+1.85,.0011,Part.Dry,hue,1,0);
        }
      }
    }
  }else if(species===Species.Runner){
    // Short fleshy leaves clustered around creeping, sand-hugging stems.
    for(let i=0;i<6;i++){
      const a=i*2.4, axis=dir(a,.12+random()*.16,.11+.06*random());
      const start=new V(0,-.065,0);
      strip(start,axis,new V(),a+1.57,.008,Part.Wood,.6,1);
      for(let k=0;k<9;k++){
        const b=a+k*2.4;
        strip(start.clone().addScaledVector(axis,.5+.06*k),dir(b,.071,.098+.065*random()),
          dir(b,.015,-.056),b+1.57,.019+.016*random(),Part.Succulent,random(),6,k%3?2:1);
      }
    }
  }else{
    for(let i=0;i<13;i++){
      const a=i*2.4, radius=.34+.5*random(), height=1.38-.85*radius+.26*random();
      const trunk=dir(a,radius,height), root=new V(0,-.09,0);
      strip(root,trunk,new V(),a+1.5,.021,Part.Wood,random(),10);
      strip(root,trunk,new V(),a,.018,Part.Wood,.4,10,1);
      for(let j=0;j<8;j++){
        const base=root.clone().addScaledVector(trunk,.3+j*.10);
        const theta=2.4*j+a, shoot=dir(theta,.18+.18*random(),.22+.2*random());
        strip(base,shoot,new V(),theta+1.57,.007,Part.Wood,random(),3);
        const hue=random();
        for(let k=0;k<11;k++){
          const origin=base.clone().addScaledVector(shoot,.14+.086*k);
          const b=theta+k*2.4, len=.068+.081*random();
          strip(origin,dir(b,len,len*(.34+random())),dir(b,.012,-len*(.38+.43*random())),
            b+1.57,len*(.22+.16*random()),Part.Leaf,hue*.48+.42*random()+k*.01,6,k%4===0?1:2);
        }
      }
    }
  }
  const geo=new THREE.InstancedBufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('trait',new THREE.Float32BufferAttribute(traits,4));
  geo.setIndex(levels[0]);
  geo.computeVertexNormals();
  geo.setIndex(levels.flat());
  let offset=0;
  const ranges=levels.map(level=>{
    const start=offset;
    offset+=level.length;
    return {start,count:level.length};
  });
  return {geo,ranges};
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
  private readonly batches:{geo:THREE.InstancedBufferGeometry,shadow:THREE.InstancedBufferGeometry,
    ranges:Range[],center:THREE.Vector3,level:number}[]=[];
  private tier:QualityTier='high';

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
    const data:number[][]=[[],[],[],[]];
    function plant(x:number,z:number,size:number,species:Species) {
      const bush=species===Species.Shrub;
      const y=getBeachMeshHeightCPU(x,z,cache);
      // Tilt surface-hugging runners with the actual beach triangles.
      const slope=(dx:number,dz:number)=>(getBeachMeshHeightCPU(x+dx,z+dz,cache)
           -getBeachMeshHeightCPU(x-dx,z-dz,cache))/.32;
      const row=[x,y,z,size,rnd()*tau,rnd(),species===Species.Runner?slope(.16,0):0,
                 species===Species.Runner?slope(0,.16):0];
      data[species].push(...row);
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
        const exposed=z<12.35+.36*Math.sin(x*1.3) || Math.cos(cx*2+cz*1.5)>.84;
        plant(x,z,scale*(.55+.61*rnd())*Math.min(1,.35+edge),exposed?Species.Straw:Species.Reed);
      }
    }
    for(let i=0;i<115;i++){
      const x=rnd()*40-20,z=12.4+rnd()*13;
      if(Math.abs(x-duneTrail(z))<2.3 || Math.abs(x)<5)continue;
      plant(x,z,.42+rnd()*.75,Species.Shrub);
    }
    for(const [x,z,s] of [[-2.8,16,.99],[-3.6,15,.7],[2.9,16.6,1.07],[3.6,15.6,.8],
      [-4.4,12.8,.54],[4.2,13.1,.68],[-2,19,.74],[2.6,20,.95]]){
      plant(x,z,s,Species.Shrub);
    }
    // Colonies follow the trail margins and the first dry ridge.
    for(let i=0;i<92;i++){
      const cz=11.1+rnd()*6.1;
      const cx=i%3 ? rnd()*30-15 : duneTrail(cz)+(i%2?1:-1)*(.95+rnd()*.55);
      for(let k=0;k<7;k++){
        const x=cx+.34*Math.sin(k*2.4)*rnd(),z=cz+.19*Math.cos(k*2.4);
        if(Math.abs(x-duneTrail(z))<.76 || getBeachMeshHeightCPU(x,z,cache)<.81)continue;
        plant(x,z,.46+.56*rnd(),Species.Runner);
      }
    }
    this.footprint=new THREE.CanvasTexture(map);
    this.footprint.flipY=false;
    for(const species of [Species.Reed,Species.Shrub,Species.Runner,Species.Straw]){
      const {geo:template,ranges}=specimen(species,rnd);
      // Cull per dune patch. All patches of a species share the strip buffers.
      const tiles=new Map<number,number[]>();
      const points=data[species];
      for(let i=0;i<points.length;i+=8){
        const key=Math.floor(points[i]/6)+16*Math.floor(points[i+2]/5);
        if(!tiles.has(key))tiles.set(key,[]);
        tiles.get(key)!.push(...points.slice(i,i+8));
      }
      for(const tile of tiles.values()){
        const geo=new THREE.InstancedBufferGeometry();
        geo.setIndex(template.index);
        geo.setAttribute('position',template.getAttribute('position'));
        geo.setAttribute('normal',template.getAttribute('normal'));
        geo.setAttribute('trait',template.getAttribute('trait'));
        const attr=new THREE.InstancedInterleavedBuffer(new Float32Array(tile),8);
        geo.setAttribute('origin',new THREE.InterleavedBufferAttribute(attr,4,0));
        geo.setAttribute('variety',new THREE.InterleavedBufferAttribute(attr,2,4));
        geo.setAttribute('groundSlope',new THREE.InterleavedBufferAttribute(attr,2,6));
        geo.instanceCount=attr.count;
        const box=new THREE.Box3();
        for(let i=0;i<tile.length;i+=8)box.expandByPoint(new V().fromArray(tile,i));
        geo.boundingSphere=box.getBoundingSphere(new THREE.Sphere());
        geo.boundingSphere.radius+=species===Species.Shrub?2.45:1.6;
        const shadow=new THREE.InstancedBufferGeometry();
        shadow.setIndex(geo.index);
        shadow.attributes={...geo.attributes};
        shadow.instanceCount=geo.instanceCount;
        shadow.boundingSphere=geo.boundingSphere;
        shadow.setDrawRange(ranges[2].start,ranges[2].count);
        this.batches.push({geo,shadow,ranges,center:geo.boundingSphere.center,level:-1});
        this.group.add(new THREE.Mesh(geo,this.material));
        this.casters.add(new THREE.Mesh(shadow,this.depthMaterial));
      }
    }
    this.quality(tier);
  }
  shade(renderer:THREE.WebGLRenderer,sun:THREE.Vector3,enabled:boolean){
    const u=this.material.uniforms;
    u.uCast.value=0;
    if(!this.group.visible)return;
    // Hysteresis keeps whole patches stable around LOD boundaries. Sun and
    // eye passes share the same deformation, but distant shadows are cheaper.
    for(const batch of this.batches){
      const {geo,ranges,level,center}=batch;
      const d=center.distanceTo(u.uCameraPos.value);
      const near=this.tier==='high'?5.75:3.8;
      const mid=this.tier==='high'?11.75:7.5;
      const detail=this.tier==='low'?2:d<near+(level===0?.6:0)?0:d<mid+(level===1?1:0)?1:2;
      if(level===detail)continue;
      batch.level=detail;
      geo.setDrawRange(ranges[detail].start,ranges[detail].count);
      const caster=ranges[detail===0?1:2];
      batch.shadow.setDrawRange(caster.start,caster.count);
    }
    if(!enabled)return;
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
    this.tier=tier;
  }
  dispose(){
    this.footprint.dispose();
    this.material.dispose();
    this.shadow.dispose();
    this.depthMaterial.dispose();
    for(const g of this.batches){g.geo.dispose();g.shadow.dispose();}
  }
}

