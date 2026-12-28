import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { QualityProfile } from '../core/QualityManager';

import { PanelRain } from './PanelRain';
import type { GlassLayout } from './GlassDrops';

const CINEMATIC_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uSharp: {value:0},
    uWetGlass: {value:false},
    uGlassNormals: {value:null},
    uGlassSize: {value:new THREE.Vector2()},
    uRainIntensity: { value: 0 },
    uLensDropsEnabled: { value: 0 },
    uVignetteStrength: { value: 0.16 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uSharp;
    #ifdef PANEL_RAIN
    uniform bool uWetGlass;
    uniform sampler2D uGlassNormals;
    uniform vec2 uGlassSize;
    #endif
    uniform float uRainIntensity;
    uniform float uLensDropsEnabled;
    uniform float uVignetteStrength;

    varying vec2 vUv;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    // Very sparse, subtle optical lens droplets (OFF by default so web copy stays readable)
    vec2 computeLensDropOffset(vec2 uv, float time, float intensity) {
      vec2 grid = uv * vec2(9.0, 5.5);
      vec2 id = floor(grid);
      vec2 f = fract(grid) - 0.5;
      float rnd = hash21(id);
      if (rnd > intensity * 0.42) return vec2(0.0);

      float dropT = fract(time * (0.08 + rnd * 0.09) + rnd * 10.0);
      vec2 center = vec2((hash21(id + 7.1) - 0.5) * 0.55, 0.35 - dropT * 0.72);
      vec2 diff = f - center;
      float r = length(vec2(diff.x, diff.y * 0.72));
      float mask = smoothstep(0.11, 0.04, r) * smoothstep(0.0, 0.15, dropT) * smoothstep(1.0, 0.75, dropT);
      return diff * mask * 0.032;
    }

    void main() {
      vec2 uv = vUv;
      if (uLensDropsEnabled > 0.5 && uRainIntensity > 0.05) {
        uv += computeLensDropOffset(uv, uTime, uRainIntensity);
      }

      vec4 texel = texture2D(tDiffuse, clamp(uv, 0.001, 0.999));

      // Scale in the final grade pass. Limit sharpening by local contrast
      // to protect bright glitter, thin foam lines and the silhouette.
      #ifdef MOBILE_UPSCALE
      if(uSharp>0.){
        vec2 px=1./vec2(textureSize(tDiffuse,0));
        vec3 n=texture2D(tDiffuse,uv+vec2(0.,px.y)).rgb;
        vec3 s=texture2D(tDiffuse,uv-vec2(0.,px.y)).rgb;
        vec3 e=texture2D(tDiffuse,uv+vec2(px.x,0.)).rgb;
        vec3 w=texture2D(tDiffuse,uv-vec2(px.x,0.)).rgb;
        vec3 low=min(min(n,s),min(e,w));
        vec3 high=max(max(n,s),max(e,w));
        vec3 mean=(n+s+e+w)*.25;
        float contrast=dot((high-low)/(high+low+.022),vec3(.21,.72,.07));
        vec3 details=(texel.rgb-mean)*uSharp*(1.-.78*contrast);
        vec3 bound=.12*texel.rgb;
        texel.rgb+=clamp(details,-bound,bound);
      }
      #endif
      #ifdef PANEL_RAIN
      // Refract the same linear HDR image as the dry pixels, before the single ACES pass.
      if (uWetGlass) {
        vec4 bead=texture2D(uGlassNormals,vUv);
        if (bead.a>.005) {
          vec2 n=bead.xy*2.-1.;
          vec2 refracted=clamp(vUv-n*(4.+bead.z*33.)/uGlassSize,.001,.999);
          vec3 liquid=texture2D(tDiffuse,refracted).rgb;
          float edge=dot(n,n);
          vec3 normal=normalize(vec3(n,sqrt(max(.08,1.-edge))));
          float gleam=pow(max(0.,dot(normal,normalize(vec3(-.37,.55,.74)))),26.);
          float sky=max(0.,dot(normal,vec3(.16,-.93,.2)));
          liquid=liquid*(.87-.4*edge-.19*n.y)+vec3(.83,.94,1.)*(.105*sky+.65*gleam);
          texel.rgb=mix(texel.rgb,liquid,bead.a);
        }
      }
      #endif
      // Ultra-subtle optical lens falloff (preserves clean edge readability)
      vec2 d = vUv - 0.5;
      float vig = 1.0 - dot(d, d) * uVignetteStrength;
      texel.rgb *= clamp(vig, 0.75, 1.0);

      gl_FragColor = texel;
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
};

/**
 * HDR Linear Post-Processing pipeline via Three.js EffectComposer:
 * - HalfFloat HDR render target preserves physical solar glint luminance > 1.0
 * - Restrained high-threshold UnrealBloomPass adds soft specular airiness without washing out
 * - Subtle optical lens vignette & optional (default-off) rain lens droplets
 * - Final grade applies ACES Filmic Tone Mapping + Linear-to-sRGB display encoding
 */
export class PostProcessing {
  public readonly composer: EffectComposer;

  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly bloomPass: UnrealBloomPass;
  private readonly gradePass: ShaderPass;
  private sharp=0;
  private glass?:PanelRain;
  private layout?:()=>GlassLayout|null;
  private qualityLevel=0;
  private debug=false;
  private lastDraw=0;

  public setGlassPanels(provider:()=>GlassLayout|null) {
    this.layout=provider;
    this.gradePass.material.defines.PANEL_RAIN=1;
    this.gradePass.material.needsUpdate=true;
  }
  public setGlassQuality(level:number) { this.qualityLevel=level; }
  public get dropCount() { return this.glass?.simulation.drops.length ?? 0; }

  private updateGlass() {
    const uniforms=this.gradePass.uniforms;
    uniforms.uWetGlass.value=false;
    const rain=uniforms.uRainIntensity.value;
    const now=performance.now();
    const seconds=this.lastDraw ? (now-this.lastDraw)/1000 : 0;
    this.lastDraw=now;
    if (this.debug || document.hidden || (!this.dropCount && rain<=0)) return;
    const layout=this.layout?.();
    if (!layout?.panels.length) { this.glass?.simulation.clear(); return; }
    const glass=this.glass ??= new PanelRain();
    const map=glass.draw(this.composer.renderer,layout,seconds,rain,this.qualityLevel);
    uniforms.uGlassNormals.value=map;
    uniforms.uWetGlass.value=!!map;
    uniforms.uGlassSize.value.copy(glass.extent);
  }
  private bloomEnabled: boolean;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
    private readonly supportsFloatRT: boolean,
    profile: QualityProfile
  ) {
    this.bloomEnabled = this.supportsFloatRT && profile.bloomEnabled;

    this.renderTarget = new THREE.WebGLRenderTarget(
      Math.max(1, width),
      Math.max(1, height),
      {
        type: supportsFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        samples: supportsFloatRT ? 2 : 0,
      }
    );

    this.composer = new EffectComposer(renderer, this.renderTarget);

    const renderPass = new RenderPass(scene, camera);
    this.composer.addPass(renderPass);

    // High HDR threshold (2.35) & tight radius (0.24): foam & clouds NEVER bloom; only hottest pinpoint solar glints get subtle optical halation
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, width), Math.max(1, height)),
      0.075,
      0.24,
      2.35
    );
    this.bloomPass.enabled = this.bloomEnabled;
    this.composer.addPass(this.bloomPass);

    this.gradePass = new ShaderPass(CINEMATIC_GRADE_SHADER);
    // Grade and encode directly to screen; no intermediate full-size MSAA resolve.
    this.gradePass.needsSwap = false;
    this.composer.addPass(this.gradePass);
  }

  public applyQuality(profile: QualityProfile): void {
    this.bloomEnabled = this.supportsFloatRT && profile.bloomEnabled;
    this.bloomPass.enabled = this.bloomEnabled;
  }

  public setSize(width: number, height: number, dpr: number, sharp=0): void {
    if ((sharp > 0) !== (this.sharp > 0)) {
      const material = this.gradePass.material;
      if (sharp > 0) material.defines.MOBILE_UPSCALE = 1;
      else delete material.defines.MOBILE_UPSCALE;
      material.needsUpdate = true;
    }
    this.sharp = sharp;
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(Math.max(1, width), Math.max(1, height));
    this.bloomPass.resolution.set(
      Math.max(1, width * dpr),
      Math.max(1, height * dpr)
    );
  }

  public update(
    time: number,
    rainIntensity: number,
    lensDropsEnabled: boolean,
    sunIntensity: number,
    debugViewActive = false
  ): void {
    this.debug=debugViewActive;
    this.gradePass.uniforms.uSharp.value=debugViewActive?0:this.sharp;
    this.gradePass.uniforms.uTime.value = time;
    this.gradePass.uniforms.uRainIntensity.value = debugViewActive
      ? 0.0
      : rainIntensity;
    this.gradePass.uniforms.uLensDropsEnabled.value =
      !this.layout && !debugViewActive && lensDropsEnabled ? 1.0 : 0.0;
    this.gradePass.uniforms.uVignetteStrength.value = debugViewActive
      ? 0.0
      : 0.16;

    this.bloomPass.enabled = this.bloomEnabled && !debugViewActive;
    if (this.bloomPass.enabled) {
      this.bloomPass.strength = 0.05 + Math.min(1.5, sunIntensity) * 0.028;
    }
  }

  public render(): void {
    if (this.layout) this.updateGlass();
    this.composer.render();
  }

  public dispose(): void {
    this.glass?.dispose();
    this.bloomPass.dispose();
    this.gradePass.dispose();
    this.composer.dispose();
  }
}
