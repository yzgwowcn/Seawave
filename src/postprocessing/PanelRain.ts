import * as THREE from 'three';
import { GlassDrops, MAX_DROPS, type GlassLayout } from './GlassDrops';

// A single sparse instanced draw produces packed normals. No scene copy or extra GL context.
export class PanelRain {
  readonly simulation = new GlassDrops();
  private readonly target = new THREE.WebGLRenderTarget(1,1,{
    depthBuffer:false, stencilBuffer:false, generateMipmaps:false
  });
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly shape = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DROPS*4),4);
  private readonly bounds = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DROPS*4),4);
  private readonly style = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DROPS*2),2);
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly clear = new THREE.Color();
  readonly extent = new THREE.Vector2();
  private readonly material = new THREE.ShaderMaterial({
    depthWrite:false, depthTest:false, toneMapped:false, blending:THREE.NoBlending,
    uniforms:{extent:{value:this.extent}},
    vertexShader:`
      uniform vec2 extent;
      attribute vec4 shape, bounds;
      attribute vec2 style;
      varying vec2 local, pixel, edge;
      varying vec4 box;
      varying float radius;
      void main(){
        local=position.xy;
        pixel=shape.xy+local*shape.zw;
        edge=style;
        box=bounds;
        radius=shape.z;
        gl_Position=vec4(pixel/extent*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
      }`,
    fragmentShader:`
      varying vec2 local, pixel, edge;
      varying vec4 box;
      varying float radius;
      void main(){
        // Rounded rectangle distance, measured in the host's CSS coordinate system.
        vec2 q=abs(pixel-box.xy)-box.zw+edge.x;
        float inset=edge.x-length(max(q,0.))-min(max(q.x,q.y),0.);
        vec2 xy=local;
        xy.x*=1.-.115*xy.y;
        float r2=dot(xy,xy);
        float alpha=(1.-smoothstep(.64,1.,r2))*smoothstep(.7,1.8,inset)*edge.y;
        if(alpha<.01) discard;
        vec3 n=normalize(vec3(xy.x,-xy.y,sqrt(max(.08,1.-r2))));
        gl_FragColor=vec4(n.xy*.5+.5,radius/12.,alpha);
      }`
  });
  constructor() {
    const g=this.geometry;
    g.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0,-1,1,0,1,1,0,1,-1,0],3));
    g.setIndex([0,1,2,0,2,3]);
    g.setAttribute('shape',this.shape.setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('bounds',this.bounds.setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('style',this.style.setUsage(THREE.DynamicDrawUsage));
    const mesh=new THREE.Mesh(g,this.material);
    mesh.frustumCulled=false;
    this.scene.add(mesh);
  }

  draw(renderer:THREE.WebGLRenderer, layout:GlassLayout, dt:number, rain:number, level:number) {
    const {width,height}=layout;
    const limit=[80,128,192,240,MAX_DROPS][level];
    this.simulation.step(dt,rain,layout,limit);
    const drops=this.simulation.drops;
    if (!drops.length) return null;
    this.extent.set(width,height);
    const scale=Math.min(level===0 ? .9 : 1.3,Math.sqrt([270000,400000,560000,720000,1250000][level]/(width*height)));
    this.target.setSize(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
    this.geometry.instanceCount=drops.length;
    drops.forEach((d,i)=>{
      const p=d.panel, r=Math.sqrt(d.mass);
      this.shape.setXYZW(i,p.x+d.x,p.y+d.y,r,r*(1+.005*d.speed));
      this.bounds.setXYZW(i,p.x+p.width/2,p.y+p.height/2,p.width/2,p.height/2);
      this.style.setXY(i,Math.min(p.radius,p.width/2,p.height/2),Math.min(1,d.age*8,(r-.55)*1.3));
    });
    this.shape.needsUpdate=this.bounds.needsUpdate=this.style.needsUpdate=true;
    const prev=renderer.getRenderTarget(), alpha=renderer.getClearAlpha();
    renderer.getClearColor(this.clear);
    const auto=renderer.autoClear;
    try {
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0x808000,0);
      renderer.autoClear=false;
      renderer.clear(true,false,false);
      renderer.render(this.scene,this.camera);
    } finally {
      renderer.setClearColor(this.clear,alpha);
      renderer.autoClear=auto;
      renderer.setRenderTarget(prev);
    }
    return this.target.texture;
  }
  dispose() {
    this.simulation.clear();
    this.target.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
