import * as THREE from 'three';
import noiseGlsl from '../shaders/noise.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import skyFragGlsl from '../shaders/sky.frag.glsl';
import {
  EnvironmentState,
  computeSunDirection,
  kelvinToTint,
} from './EnvironmentState';

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * Procedural Rayleigh + Mie Atmospheric Sky Dome.
 */
export class Sky {
  public readonly mesh: THREE.Mesh;

  private readonly material: THREE.ShaderMaterial;
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();

  constructor() {
    const geometry = new THREE.SphereGeometry(4800, 48, 32);

    this.material = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: [noiseGlsl, lightingGlsl, skyFragGlsl].join('\n'),
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 0.5, -0.86) },
        uSunIntensity: { value: 1.35 },
        uSkyTurbidity: { value: 2.0 },
        uCloudCoverage: { value: 0.25 },
        uCloudDensity: { value: 0.52 },
        uFogDensity: { value: 0.14 },
        uColorTempTint: { value: new THREE.Color(1, 1, 1) },
        uLightningFlash: { value: 0.0 },
        uLightningDir: { value: new THREE.Vector3(-0.3, 0.25, -0.92) },
      },
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  public update(state: EnvironmentState, cameraPos: THREE.Vector3): void {
    this.mesh.position.copy(cameraPos);
    computeSunDirection(state.sunElevation, state.sunAzimuth, this.sunDir);
    kelvinToTint(state.colorTemperature, this.colorTint);

    const u = this.material.uniforms;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunIntensity.value = state.sunIntensity;
    u.uSkyTurbidity.value = state.skyTurbidity;
    u.uCloudCoverage.value = state.cloudCoverage;
    u.uCloudDensity.value = state.cloudDensity;
    u.uFogDensity.value = state.fogDensity;
    u.uColorTempTint.value.copy(this.colorTint);
    u.uLightningFlash.value = state.lightningFlash;
    u.uLightningDir.value.copy(state.lightningDirection);
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
