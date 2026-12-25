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

  private readonly material: THREE.ShaderMaterial;
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();
  private readonly windDirVec = new THREE.Vector2();

  constructor(profile: QualityProfile) {
    const geometry = new THREE.SphereGeometry(4400, 48, 32);

    this.material = new THREE.ShaderMaterial({
      vertexShader: CLOUDS_VERT,
      fragmentShader: [noiseGlsl, lightingGlsl, cloudsFragGlsl].join('\n'),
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
        uCloudSteps: { value: profile.cloudSteps },
      },
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -9;
  }

  public applyQuality(profile: QualityProfile): void {
    this.material.uniforms.uCloudSteps.value = profile.cloudSteps;
  }

  public update(
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number
  ): void {
    this.mesh.position.copy(cameraPos);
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
    this.material.dispose();
  }
}
