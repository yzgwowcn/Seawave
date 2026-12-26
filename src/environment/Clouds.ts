import * as THREE from 'three';
import noiseGlsl from '../shaders/noise.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import cloudsFragGlsl from '../shaders/clouds.frag.glsl';
import {
  EnvironmentState,
  computeSunDirection,
  kelvinToTint,
} from './EnvironmentState';
import { QualityProfile } from '../core/QualityManager';

const CLOUDS_VERT = /* glsl */ `
  varying vec3 vWorldDir;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * Ray-Marched Volumetric Cloud Dome synchronized with wind direction,
 * solar scattering, sunset rim light, and storm lightning flashes.
 */
export class Clouds {
  public readonly mesh: THREE.Mesh;

  private readonly shell: THREE.Mesh;
  private readonly dome = new THREE.Scene();
  private readonly target: THREE.WebGLRenderTarget;
  private readonly clearColor = new THREE.Color();
  private readonly screenMaterial: THREE.ShaderMaterial;
  private scale: number;
  private readonly material: THREE.ShaderMaterial;
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();
  private readonly windDirVec = new THREE.Vector2();

  constructor(profile: QualityProfile, supportsFloatRT: boolean) {
    this.scale = profile.cloudResolutionScale;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: supportsFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: false,
    });
    const geometry = new THREE.SphereGeometry(4400, 48, 32);

    this.material = new THREE.ShaderMaterial({
      vertexShader: CLOUDS_VERT,
      fragmentShader: ['#define IS_CLOUD_FRAGMENT 1', noiseGlsl, lightingGlsl, cloudsFragGlsl].join('\n'),
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0, 0.5, -0.86) },
        uSunIntensity: { value: 1.35 },
        uSkyTurbidity: { value: 2.0 },
        uCloudCoverage: { value: 0.25 },
        uCloudDensity: { value: 0.52 },
        uCloudSpeed: { value: 0.42 },
        uFogDensity: { value: 0.14 },
        uWindDir: { value: new THREE.Vector2(0.4, 0.9) },
        uColorTempTint: { value: new THREE.Color(1, 1, 1) },
        uLightningFlash: { value: 0.0 },
        uLightningDir: { value: new THREE.Vector3(-0.3, 0.25, -0.92) },
        uNoiseOctaves: { value: 4 },
        uCloudSteps: { value: profile.cloudSteps },
      },
    });

    this.shell = new THREE.Mesh(geometry, this.material);
    this.shell.frustumCulled = false;
    this.dome.add(this.shell);

    // Normal blending into transparent black stores premultiplied radiance.
    // Filter that radiance, then composite at the far plane behind opaque rocks.
    this.screenMaterial = new THREE.ShaderMaterial({
      uniforms: { cloudMap: { value: this.target.texture } },
      vertexShader: `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }
      `,
      fragmentShader: `
        uniform sampler2D cloudMap;
        varying vec2 vUv;
        void main() { gl_FragColor = texture2D(cloudMap, vUv); }
      `,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.screenMaterial);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -9;
  }

  public applyQuality(profile: QualityProfile): void {
    this.scale = profile.cloudResolutionScale;
    this.material.uniforms.uCloudSteps.value = profile.cloudSteps;
  }

  public setSize(width: number, height: number): void {
    this.target.setSize(
      Math.max(1, Math.round(width * this.scale)),
      Math.max(1, Math.round(height * this.scale))
    );
  }

  public get pixelCount(): number {
    return this.target.width * this.target.height;
  }

  public compile(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    renderer.compile(this.dome, camera);
  }

  public render(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    if (!this.mesh.visible) return;
    const previous = renderer.getRenderTarget();
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0, 0);
    renderer.render(this.dome, camera);
    renderer.setRenderTarget(previous);
    renderer.setClearColor(this.clearColor, alpha);
  }

  public update(
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number
  ): void {
    this.dome.position.copy(cameraPos);
    this.mesh.visible = state.cloudCoverage >= 0.015 && state.cloudDensity >= 0.015;
    computeSunDirection(state.sunElevation, state.sunAzimuth, this.sunDir);
    kelvinToTint(state.colorTemperature, this.colorTint);
    this.windDirVec.set(
      Math.sin(state.windDirection),
      Math.cos(state.windDirection)
    );

    const u = this.material.uniforms;
    u.uTime.value = time;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunIntensity.value = state.sunIntensity;
    u.uSkyTurbidity.value = state.skyTurbidity;
    u.uCloudCoverage.value = state.cloudCoverage;
    u.uCloudDensity.value = state.cloudDensity;
    u.uCloudSpeed.value = state.cloudSpeed;
    u.uFogDensity.value = state.fogDensity;
    u.uWindDir.value.copy(this.windDirVec);
    u.uColorTempTint.value.copy(this.colorTint);
    u.uLightningFlash.value = state.lightningFlash;
    u.uLightningDir.value.copy(state.lightningDirection);
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.screenMaterial.dispose();
    this.shell.geometry.dispose();
    this.material.dispose();
    this.target.dispose();
  }
}
