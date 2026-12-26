import * as THREE from 'three';
import { computeSunDirection, EnvironmentState } from '../environment/EnvironmentState';
import { COAST_BOUNDS as bounds, getSeabedHeightCPU } from './CoastLayout';

// RG = height (m), velocity (m/s). BA = previous slope for ocean vertex shading.
// No flux across the measured water/rock boundary. Absorb outgoing waves at the box edges.
const propagate = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D history, flow;
  uniform vec2 texel;
  uniform float dt, spacing, drive;
  float neighbor(vec2 d, float h) {
    vec2 q = vUv + d;
    return texture2D(flow, q).a > 0.5 ? texture2D(history, q).r : h;
  }
  void main() {
    vec4 f = texture2D(flow, vUv);
    if (f.a < 0.5) { gl_FragColor = vec4(0.); return; }
    vec2 prev = texture2D(history, vUv).rg;
    float h = prev.x;
    float l = neighbor(vec2(-texel.x,0.), h);
    float r = neighbor(vec2(texel.x,0.), h);
    float b = neighbor(vec2(0.,-texel.y), h);
    float t = neighbor(vec2(0.,texel.y), h);
    float lap = (l+r+b+t-4.*h)/(spacing*spacing);
    vec2 edge = min(vUv,1.-vUv)/texel;
    float absorb = 1.-smoothstep(1.,8.,min(edge.x,edge.y));
    float v = (prev.y + dt*(2.56*lap - 13.*h + drive*f.b*clamp(1.-h/0.095,0.,1.)))*exp(-dt*(2.6+14.*absorb));
    float nextH = clamp(h + dt*v,-0.12,0.12)*exp(-dt*absorb*10.);
    gl_FragColor = vec4(nextH, v, vec2(r-l,t-b)/(2.*spacing));
  }
`;

// Project sunlight to the local bottom. Reference: Evan Wallace, WebGL Water
// (MIT), projected ray density. Here the reference is a flat interface over
// the same sloping bathymetry. The signed fold orientation is immaterial.
const project = /* glsl */ `
  attribute vec3 bed;
  uniform vec2 origin, extent;
  uniform sampler2D surface, flow;
  uniform vec3 sun;
  uniform float time;
  varying vec2 reference;
  varying float transmission;
  vec2 projectRay(vec3 n, float depth) {
    vec3 ray = refract(-sun, n, 1./1.333);
    // Intersect the tangent plane of the seabed. At low sun a horizontal
    // receiver over-projects deep rays all the way into the swash zone.
    return ray.xz * depth / max(0.25, dot(bed.yz,ray.xz)-ray.y);
  }
  void main() {
    vec2 p = origin + uv*extent;
    vec2 d = 1./vec2(textureSize(surface,0));
    float h = texture2D(surface,uv).r;
    float depth = max(h-bed.x,0.);
    vec2 slope = vec2(
      texture2D(surface,uv+vec2(d.x,0)).r-texture2D(surface,uv-vec2(d.x,0)).r,
      texture2D(surface,uv+vec2(0,d.y)).r-texture2D(surface,uv-vec2(0,d.y)).r
    ) / (2.*d*extent);
    // Small gravity ripples below the coastal wave mesh spacing.
    vec2 ripple = p + .14*sin(2.6*p.yx + 1.3*p + vec2(.7,-.9)*time)
                    + .079*sin(vec2(4.1,-4.9)*p + 2.3*p.yx - time*.52);
    slope += vec2(.031,.059)*cos(dot(ripple,vec2(5.1,9.3))-10.2*time)
           + vec2(-.054,.017)*cos(dot(ripple,vec2(-10.6,3.2))-10.42*time)
           + vec2(.020,-.032)*cos(dot(p,vec2(8.,-12.5))-12.06*time)
           + vec2(.03,.008)*cos(dot(p,vec2(17.2,4.6))-13.2*time)
           + vec2(-.01,.034)*cos(dot(ripple,vec2(-4.2,14.4))-12.12*time);
    vec3 normal = normalize(vec3(-slope.x,1.,-slope.y));
    reference = p + projectRay(vec3(0,1,0),depth);
    transmission = texture2D(flow,uv).a*smoothstep(.02,.16,depth);
    vec2 receiver = p + projectRay(normal,depth);
    gl_Position = vec4((receiver-origin)/extent*2.-1.,0.,1.);
  }
`;

export class CoastResponse {
  private readonly camera = new THREE.Camera();
  private readonly scene = new THREE.Scene();
  private readonly quad = new THREE.PlaneGeometry(2, 2);
  private grid = new THREE.PlaneGeometry(2, 2);
  private readonly wave = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: {
      texel: { value: new THREE.Vector2() }, spacing: { value: 0 },
      history: { value: null }, flow: { value: null }, dt: { value: 0 }, drive: { value: 0 },
    },
    vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: propagate,
  });
  private readonly light = new THREE.ShaderMaterial({
    transparent: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    forceSinglePass: true, depthTest: false, depthWrite: false,
    uniforms: {
      origin: { value: new THREE.Vector2(bounds.minX, bounds.minZ) },
      extent: { value: new THREE.Vector2(bounds.sizeX, bounds.sizeZ) },
      sun: { value: new THREE.Vector3() }, surface: { value: null }, flow: { value: null },
      time: { value: 0 }, pixelsPerArea: { value: 1 },
    },
    vertexShader: project,
    fragmentShader: /* glsl */ `
      varying vec2 reference;
      varying float transmission;
      uniform float pixelsPerArea;
      void main() {
        vec2 x = dFdx(reference), y = dFdy(reference);
        float density = abs(x.x*y.y-x.y*y.x)*pixelsPerArea;
        gl_FragColor = vec4(min(density,6.)*transmission/6.,0.,0.,1.);
      }
    `,
  });
  private readonly mesh = new THREE.Mesh(this.quad, this.wave);
  private current = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private next = this.current.clone();
  private readonly focus = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private available = false;
  public projected = false;
  public get waves() { return this.available ? this.current.texture : null; }
  public get irradiance() { return this.projected ? this.focus.texture : null; }
  public get bytes() {
    return this.available ? this.current.width*this.current.height*16 + this.focus.width*this.focus.height*4 : 0;
  }
  constructor() {
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  resize(width: number, height: number, floating: boolean) {
    this.available = floating && width >= 240;
    this.projected = false;
    this.grid.dispose();
    const x = this.available ? width : 1;
    const z = this.available ? height : 1;
    const waveX = this.available ? x/2 : 1;
    const waveZ = this.available ? z/2 : 1;
    this.current.setSize(waveX, waveZ);
    this.next.setSize(waveX, waveZ);
    const scale = width >= 480 ? 2 : 1;
    this.focus.setSize(this.available ? width*scale : 1, this.available ? height*scale : 1);
    if (!this.available) return;
    this.wave.uniforms.texel.value.set(1/waveX, 1/waveZ);
    this.wave.uniforms.spacing.value = bounds.sizeX/waveX;
    this.light.uniforms.pixelsPerArea.value = this.focus.width*this.focus.height/(bounds.sizeX*bounds.sizeZ);
    this.grid = new THREE.PlaneGeometry(2, 2, x, z);
    const uv = this.grid.getAttribute('uv');
    const bed = new Float32Array(uv.count*3);
    for (let i = 0; i < uv.count; i++) {
      bed[i*3] = getSeabedHeightCPU(bounds.minX + uv.getX(i)*bounds.sizeX, bounds.minZ + uv.getY(i)*bounds.sizeZ);
    }
    const stride = x + 1;
    for (let i = 0; i < uv.count; i++) {
      const col = i % stride;
      const row = Math.floor(i / stride);
      // PlaneGeometry UV.y decreases from the first row to the last.
      const l = col > 0 ? i-1 : i, r = col < x ? i+1 : i;
      const b = row < z ? i+stride : i, t = row > 0 ? i-stride : i;
      bed[3*i+1] = (bed[3*r]-bed[3*l])*x/((r-l)*bounds.sizeX);
      bed[3*i+2] = (bed[3*t]-bed[3*b])*z*stride/((b-t)*bounds.sizeZ);
    }
    this.grid.setAttribute('bed', new THREE.BufferAttribute(bed, 3));
  }

  // Called inside CoastalInteraction's saved renderer state. Only read completed passes.
  advance(renderer: THREE.WebGLRenderer, flow: THREE.Texture, dt: number, reset: boolean, state: EnvironmentState) {
    if (!this.available) return;
    if (reset || !state.enableCoastContact || !state.enableCoastFlow || !state.enableMacroWave) {
      renderer.setClearColor(0, 0);
      renderer.setRenderTarget(this.current);
      renderer.clear(true, false, false);
      return;
    }
    this.mesh.material = this.wave;
    this.mesh.geometry = this.quad;
    const u = this.wave.uniforms;
    u.flow.value = flow;
    u.drive.value = state.pauseFoamInjection ? 0 : 6.5;
    // c = 1.6 m/s. CFL <= 0.534 at the finest 10 cm cell size.
    const steps = Math.min(3, Math.max(1, Math.ceil(dt*30)));
    u.dt.value = Math.min(dt, 0.1)/steps;
    for (let i = 0; i < steps; i++) {
      u.history.value = this.current.texture;
      renderer.setRenderTarget(this.next);
      renderer.render(this.scene, this.camera);
      [this.current, this.next] = [this.next, this.current];
    }
  }

  illuminate(renderer: THREE.WebGLRenderer, surface: THREE.Texture, flow: THREE.Texture, time: number, state: EnvironmentState) {
    const u = this.light.uniforms;
    computeSunDirection(state.sunElevation, state.sunAzimuth, u.sun.value);
    this.projected = this.available && state.enableCaustics && u.sun.value.y > 0.02;
    if (!this.projected) return;
    u.surface.value = surface;
    u.flow.value = flow;
    u.time.value = time;
    this.mesh.geometry = this.grid;
    this.mesh.material = this.light;
    renderer.setClearColor(0, 0);
    renderer.setRenderTarget(this.focus);
    renderer.clear(true, false, false);
    renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.quad.dispose();
    this.grid.dispose();
    this.wave.dispose();
    this.light.dispose();
    this.current.dispose();
    this.next.dispose();
    this.focus.dispose();
  }
}
