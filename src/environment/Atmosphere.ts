import * as THREE from 'three';
import noiseGlsl from '../shaders/noise.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import {
  EnvironmentState,
  computeSunDirection,
  kelvinToTint,
} from './EnvironmentState';

const RAIN_CURTAIN_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Distant atmospheric rain shafts & low marine sea-mist curtains drifting across the ocean
const RAIN_CURTAIN_FRAG = /* glsl */ `
  ${noiseGlsl}
  ${lightingGlsl}

  uniform float uTime;
  uniform float uRainIntensity;
  uniform float uFogDensity;
  uniform float uWindSpeed;
  uniform vec2 uWindDir;
  uniform vec3 uSunDir;
  uniform float uSunIntensity;
  uniform float uSkyTurbidity;
  uniform float uCloudCoverage;
  uniform float uCloudDensity;
  uniform vec3 uColorTempTint;
  uniform float uLightningFlash;
  uniform vec3 uLightningDir;
  uniform float uLayerSeed;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    float curtainMask = max(uRainIntensity * 0.95, smoothstep(0.55, 1.25, uFogDensity) * 0.35);
    if (curtainMask < 0.01) discard;

    // Slanted falling rain curtain shafts driven by wind
    float slant = uWindDir.x * (0.18 + uWindSpeed * 0.018);
    vec2 uv = vec2(vUv.x * 5.0 + vUv.y * slant * 2.2 - uTime * (0.04 + uWindSpeed * 0.008), vUv.y * 1.6 + uTime * (0.65 + uRainIntensity * 0.6));

    float shaftMacro = fbm2D(vec2(vUv.x * 3.2 - uTime * 0.05 + uLayerSeed, vUv.y * 0.65));
    float streaks = fbm2D(vec2(uv.x * 4.5 + uLayerSeed * 3.1, uv.y * 1.4));

    float verticalFade = smoothstep(0.0, 0.24, vUv.y) * smoothstep(1.0, 0.30, vUv.y);
    float sideFade = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x);

    float density = smoothstep(0.34, 0.84, shaftMacro * 0.62 + streaks * 0.48) * verticalFade * sideFade;
    float alpha = density * curtainMask * 0.17;
    if (alpha < 0.004) discard;

    vec3 mistCol = computeHorizonFogColor(
      normalize(vec3(vWorldPos.x, 0.0, vWorldPos.z)),
      uSunDir, uSkyTurbidity, uCloudCoverage, uCloudDensity,
      uSunIntensity, uFogDensity, uColorTempTint, uLightningFlash, uLightningDir
    );

    mistCol = mix(mistCol, mistCol * 0.84 + vec3(0.05, 0.07, 0.09)*skyFill(uSunDir.y), 0.35);
    mistCol += vec3(0.7, 0.82, 1.0) * uLightningFlash * 0.55;

    gl_FragColor = vec4(mistCol, alpha);
  }
`;

/**
 * Renders distant atmospheric rain curtains and marine boundary-layer mist sheets
 * across the mid/far ocean during rainy and stormy weather.
 */
export class Atmosphere {
  public readonly group = new THREE.Group();

  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();
  private readonly windDirVec = new THREE.Vector2();

  constructor() {
    // Two curved panoramic mist/rain curtain arcs at 260m and 680m over the sea
    const layers = [
      { radius: 260, height: 155, seed: 1.3 },
      { radius: 680, height: 340, seed: 4.7 },
    ];

    for (const l of layers) {
      // Open-ended cylindrical arc spanning the forward ocean horizon
      const geo = new THREE.CylinderGeometry(
        l.radius,
        l.radius,
        l.height,
        36,
        1,
        true,
        Math.PI * 0.58,
        Math.PI * 0.84
      );
      this.geometries.push(geo);

      const mat = new THREE.ShaderMaterial({
        vertexShader: RAIN_CURTAIN_VERT,
        fragmentShader: RAIN_CURTAIN_FRAG,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 },
          uRainIntensity: { value: 0 },
          uFogDensity: { value: 0.14 },
          uWindSpeed: { value: 4.2 },
          uWindDir: { value: new THREE.Vector2(0.4, 0.9) },
          uSunDir: { value: new THREE.Vector3(0, 0.5, -0.86) },
          uSunIntensity: { value: 1.3 },
          uSkyTurbidity: { value: 2.0 },
          uCloudCoverage: { value: 0.25 },
          uCloudDensity: { value: 0.5 },
          uColorTempTint: { value: new THREE.Color(1, 1, 1) },
          uLightningFlash: { value: 0 },
          uLightningDir: { value: new THREE.Vector3(-0.3, 0.25, -0.9) },
          uLayerSeed: { value: l.seed },
        },
      });

      this.materials.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(0, l.height * 0.44, 10.0);
      mesh.renderOrder = 3;
      this.group.add(mesh);
    }
  }

  public update(state: EnvironmentState, time: number): void {
    const visible = state.rainIntensity > 0.015 || state.fogDensity > 0.58;
    this.group.visible = visible;
    if (!visible) return;

    computeSunDirection(state.sunElevation, state.sunAzimuth, this.sunDir);
    kelvinToTint(state.colorTemperature, this.colorTint);
    this.windDirVec.set(
      Math.sin(state.windDirection),
      Math.cos(state.windDirection)
    );

    for (const m of this.materials) {
      const u = m.uniforms;
      u.uTime.value = time;
      u.uRainIntensity.value = state.rainIntensity;
      u.uFogDensity.value = state.fogDensity;
      u.uWindSpeed.value = state.windSpeed;
      u.uWindDir.value.copy(this.windDirVec);
      u.uSunDir.value.copy(this.sunDir);
      u.uSunIntensity.value = state.sunIntensity;
      u.uSkyTurbidity.value = state.skyTurbidity;
      u.uCloudCoverage.value = state.cloudCoverage;
      u.uCloudDensity.value = state.cloudDensity;
      u.uColorTempTint.value.copy(this.colorTint);
      u.uLightningFlash.value = state.lightningFlash;
      u.uLightningDir.value.copy(state.lightningDirection);
    }
  }

  public dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}
