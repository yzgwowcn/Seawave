import * as THREE from 'three';
import noiseGlsl from '../shaders/noise.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import mapGlsl from '../shaders/cloudMap.glsl';
import cloudsFragGlsl from '../shaders/clouds.frag.glsl';
import { EnvironmentState, computeSunDirection, kelvinToTint } from './EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import { createCloudNoise } from './CloudNoise';

/** One hemispherical radiance and opacity map shared by the sky, reflection
 * and direct-light occlusion. RGB stores linear, premultiplied radiance. */
export class Clouds {
  public readonly mesh: THREE.Mesh;
  private readonly dome = new THREE.Scene();
  private readonly target: THREE.WebGLRenderTarget;
  private readonly noise = createCloudNoise();
  private readonly screenMaterial: THREE.ShaderMaterial;
  private readonly material: THREE.ShaderMaterial;
  private readonly plane = new THREE.PlaneGeometry(2,2);
  private scale: number;
  private canReuse = false;
  private readonly lastSun = new THREE.Vector3();
  private lastCoverage = -1;
  private lastDensity = -1;

  constructor(profile: QualityProfile, supportsFloatRT: boolean) {
    this.scale = profile.cloudResolutionScale;
    this.target = new THREE.WebGLRenderTarget(1,1,{
      type: supportsFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: false, wrapS: THREE.RepeatWrapping,
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.material = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy,0.,1.); }
      `,
      defines: !!profile.mobileLite?{SEAWAVE_LIGHT_SHADER:1}:{},
      fragmentShader: ['#define IS_CLOUD_FRAGMENT 1',noiseGlsl,lightingGlsl,mapGlsl,cloudsFragGlsl].join('\n'),
      depthWrite: false, depthTest: false,
      uniforms: {
        uVolume: { value: this.noise },
        uLayer: { value: new THREE.Vector4() },
        uFlow: { value: new THREE.Vector4() },
        uVeil: { value: new THREE.Vector3() },
        uMotion: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3() },
        uSunIntensity: { value: 1.35 },
        uSkyTurbidity: { value: 2 },
        uCloudCoverage: { value: .25 },
        uCloudDensity: { value: .52 },
        uFogDensity: { value: .14 },
        uWindDir: { value: new THREE.Vector2() },
        uColorTempTint: { value: new THREE.Color() },
        uLightningFlash: { value: 0 },
        uLightningDir: { value: new THREE.Vector3() },
        uVisibility: { value: 15000 },
        uCloudSteps: { value: profile.cloudSteps },
      },
    });
    const quad = new THREE.Mesh(this.plane,this.material);
    quad.frustumCulled = false;
    this.dome.add(quad);

    this.screenMaterial = new THREE.ShaderMaterial({
      uniforms: { cloudMap: { value: this.target.texture } },
      vertexShader: `
        varying vec3 vRay;
        void main() {
          vec3 eye = (inverse(projectionMatrix)*vec4(position.xy,1.,1.)).xyz;
          vRay = eye * mat3(viewMatrix);
          gl_Position = vec4(position.xy,1.,1.);
        }
      `,
      fragmentShader: mapGlsl + `
        uniform sampler2D cloudMap;
        varying vec3 vRay;
        void main() {
          if (vRay.y <= 0.) discard;
          vec2 uv = cloudMapUv(normalize(vRay));
          // Average adjacent stratified samples to suppress the marching grid.
          vec2 texel = 1.0/vec2(textureSize(cloudMap,0));
          vec2 a = vec2(.68,.29)*texel;
          vec2 b = vec2(-.29,.68)*texel;
          vec4 filtered = .25*(textureLod(cloudMap,uv+a,0.) + textureLod(cloudMap,uv-a,0.)
             + textureLod(cloudMap,uv+b,0.) + textureLod(cloudMap,uv-b,0.));
          // Restore billow relief without amplifying the alpha fringe.
          vec4 broad = textureLod(cloudMap,uv,2.35);
          vec3 detail = filtered.rgb*broad.a - broad.rgb*filtered.a;
          filtered.rgb += clamp(detail*.47,-.19*filtered.rgb,.21*filtered.rgb);
          gl_FragColor = filtered;
        }
      `,
      transparent: true, premultipliedAlpha: true, depthWrite: false,
    });
    this.mesh = new THREE.Mesh(this.plane,this.screenMaterial);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -9;
  }

  public get texture() { return this.target.texture; }
  public get pixelCount() { return this.target.width * this.target.height; }

  public applyQuality(profile: QualityProfile) {
    this.scale = profile.cloudResolutionScale;
    this.material.uniforms.uCloudSteps.value = profile.cloudSteps;
    if (Boolean(this.material.defines.SEAWAVE_LIGHT_SHADER)!==(!!profile.mobileLite)) {
      if(!!profile.mobileLite) this.material.defines.SEAWAVE_LIGHT_SHADER=1;
      else delete this.material.defines.SEAWAVE_LIGHT_SHADER;
      this.material.needsUpdate=true;
    }
  }

  public setSize(width: number, height: number, mobile=-1) {
    // Keep angular sampling independent of portrait vs landscape orientation.
    const maxWidth = mobile>=0 ? [832,1056,1248,1504][mobile] : this.scale >= .5 ? 2816 : this.scale >= .4 ? 1536 : 832;
    const w = Math.max(512, Math.min(maxWidth,Math.round(Math.max(width,height)*this.scale*3.6/32)*32));
    this.canReuse = false;
    this.target.setSize(w,Math.round(w*.20));
  }

  public compile(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    renderer.compile(this.dome,camera);
  }

  public render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, calm = false) {
    if (!this.mesh.visible) { this.canReuse=false; return; }
    // A slow field moves <0.6 m per 22 ms, well below one angular texel
    // at cloud base. Reuse at most one frame; all receivers see the same map.
    const u=this.material.uniforms;
    if (calm && this.canReuse && this.lastCoverage===u.uCloudCoverage.value &&
        this.lastDensity===u.uCloudDensity.value && this.lastSun.distanceToSquared(u.uSunDir.value)<1e-7) {
      this.canReuse=false;
      return;
    }
    this.canReuse=calm;
    this.lastSun.copy(u.uSunDir.value);
    this.lastCoverage=u.uCloudCoverage.value;
    this.lastDensity=u.uCloudDensity.value;
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(this.dome,camera);
    renderer.setRenderTarget(previous);
  }

  public update(state: EnvironmentState, motion: THREE.Vector3) {
    this.mesh.visible = state.cloudCoverage >= .015 && state.cloudDensity >= .015;
    const u = this.material.uniforms;
    const c = state.cloudProfile;
    u.uLayer.value.set(c.base,c.depth,c.span,c.rows);
    u.uFlow.value.set(c.shear,c.lift,c.swirl,c.erosion);
    u.uVeil.value.set(c.cirrus,c.shelf,c.fill);
    u.uMotion.value.copy(motion);
    computeSunDirection(state.sunElevation,state.sunAzimuth,u.uSunDir.value);
    kelvinToTint(state.colorTemperature,u.uColorTempTint.value);
    u.uWindDir.value.set(Math.sin(state.windDirection),Math.cos(state.windDirection));
    u.uSunIntensity.value = state.sunIntensity;
    u.uSkyTurbidity.value = state.skyTurbidity;
    u.uCloudCoverage.value = state.cloudCoverage;
    u.uCloudDensity.value = state.cloudDensity;
    u.uFogDensity.value = state.fogDensity;
    u.uVisibility.value = state.visibility;
    u.uLightningFlash.value = state.lightningFlash;
    u.uLightningDir.value.copy(state.lightningDirection);
  }

  public dispose() {
    this.plane.dispose();
    this.material.dispose();
    this.screenMaterial.dispose();
    this.target.dispose();
    this.noise.dispose();
  }
}
