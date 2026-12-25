import * as THREE from 'three';
import noiseGlsl from '../shaders/noise.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import wavesGlsl from '../shaders/waves.glsl';
import foamGlsl from '../shaders/foam.glsl';
import oceanVertGlsl from '../shaders/ocean.vert.glsl';
import oceanFragGlsl from '../shaders/ocean.frag.glsl';
import {
  EnvironmentState,
  computeSunDirection,
  kelvinToTint,
} from '../environment/EnvironmentState';
import { QualityProfile } from '../core/QualityManager';
import { createOceanGeometry } from './OceanGeometry';
import { MAX_GERSTNER_WAVES, WaveSpectrum } from './WaveSpectrum';
import { FoamSystem } from './FoamSystem';
import { COASTAL_ROCKS } from './Shoreline';

/**
 * Primary Physically-Based Ocean Rendering System (Photorealism V2).
 * Combines camera-centered radial-log LOD geometry, 4-level RNM wave & capillary details,
 * Beer-Lambert optics, discrete sparkling sun glitter, non-regular optical caustics,
 * 4-tier porous foam with GPU Ping-Pong persistent lifecycle, and 10 diagnostic debug views.
 */
export class Ocean {
  public readonly mesh: THREE.Mesh;
  public readonly spectrum: WaveSpectrum;
  public readonly foam: FoamSystem;

  private readonly material: THREE.ShaderMaterial;
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();
  private readonly windDirVec = new THREE.Vector2();

  constructor(supportsFloatRT: boolean, profile: QualityProfile) {
    this.spectrum = new WaveSpectrum(supportsFloatRT, profile.fftSize);
    this.spectrum.setMode(profile.useFftOcean, profile.gerstnerWaveCount);
    this.foam = new FoamSystem(supportsFloatRT);

    const rockUniforms = COASTAL_ROCKS.map(
      (r) => new THREE.Vector4(r.x, r.z, r.radius, r.height)
    );
    while (rockUniforms.length < 4) {
      rockUniforms.push(new THREE.Vector4(0, 0, 0, 0));
    }

    const vertexShader = [
      `#define MAX_WAVES ${MAX_GERSTNER_WAVES}`,
      noiseGlsl,
      wavesGlsl,
      oceanVertGlsl,
    ].join('\n');

    const fragmentShader = [
      `#define MAX_WAVES ${MAX_GERSTNER_WAVES}`,
      `#define IS_OCEAN_FRAGMENT 1`,
      noiseGlsl,
      lightingGlsl,
      wavesGlsl,
      foamGlsl,
      oceanFragGlsl,
    ].join('\n');

    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: true,
      uniforms: {
        uTime: { value: 0 },
        uCameraPos: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0, 0.5, -0.86) },
        uSunIntensity: { value: 1.48 },
        uSkyTurbidity: { value: 2.1 },
        uCloudCoverage: { value: 0.28 },
        uCloudDensity: { value: 0.62 },
        uCloudSpeed: { value: 0.42 },
        uFogDensity: { value: 0.14 },
        uVisibility: { value: 15000 },
        uWindSpeed: { value: 5.2 },
        uWindDir: { value: new THREE.Vector2(0.46, 0.88) },
        uWaveHeight: { value: 0.82 },
        uSurfaceRoughness: { value: 0.034 },
        uFoamCoverage: { value: 0.34 },
        uRainIntensity: { value: 0.0 },
        uWaterAbsorption: { value: new THREE.Vector3(0.45, 0.088, 0.034) },
        uWaterScattering: { value: new THREE.Color().setRGB(0.005, 0.072, 0.112) },
        uWaterTurbidity: { value: 0.1 },
        uColorTempTint: { value: new THREE.Color(1, 1, 1) },
        uLightningFlash: { value: 0.0 },
        uLightningDir: { value: new THREE.Vector3(-0.3, 0.25, -0.92) },

        // Multi-scale waves
        uWavesA: { value: this.spectrum.wavesA },
        uWavesB: { value: this.spectrum.wavesB },
        uWaveCount: { value: this.spectrum.activeWaveCount },

        // GPU FFT cascades
        uUseFft: { value: this.spectrum.fftEnabled ? 1.0 : 0.0 },
        uFftDisp0: { value: this.spectrum.dispTex0 },
        uFftSlope0: { value: this.spectrum.slopeTex0 },
        uFftDisp1: { value: this.spectrum.dispTex1 },
        uFftSlope1: { value: this.spectrum.slopeTex1 },
        uFftStrength: { value: 0.85 },

        // Level 3 & 4 high-frequency capillary ripple map
        uRippleDetailTex: { value: this.foam.rippleTexture },

        // 4-Tier Porous Foam & Persistent Ping-Pong History
        uFoamHistoryTex: { value: this.foam.historyTexture },
        uFoamDetailTex: { value: this.foam.detailTexture },
        uFoamFieldOrigin: { value: this.foam.fieldOrigin },
        uFoamFieldSize: { value: this.foam.fieldSize },
        uFoamDensity: { value: 1.05 },
        uFoamBrightness: { value: 0.94 },
        uFoamOpacity: { value: 0.93 },
        uFoamMacroScale: { value: 1.0 },
        uFoamMesoScale: { value: 1.0 },
        uFoamMicroScale: { value: 1.0 },
        uFoamBubbleSize: { value: 1.0 },
        uFoamPorosity: { value: 0.62 },
        uFoamEdgeSharpness: { value: 0.72 },
        uFoamDistortion: { value: 0.68 },
        uFoamFragmentation: { value: 0.72 },
        uFoamNormalStrength: { value: 0.78 },
        uFoamRoughness: { value: 0.78 },
        uWhitecapThreshold: { value: 0.68 },
        uWhitecapIntensity: { value: 0.55 },
        uShoreFoamWidth: { value: 1.0 },
        uShoreFoamIntensity: { value: 0.88 },

        // Coastal rocks & Diagnostic Debug View
        uRocks: { value: rockUniforms },
        uDebugView: { value: 0 },
      },
    });

    const geometry = createOceanGeometry(
      profile.oceanRadialSegments,
      profile.oceanAngularSegments
    );

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  public applyQuality(profile: QualityProfile): void {
    this.spectrum.setMode(profile.useFftOcean, profile.gerstnerWaveCount);
    this.material.uniforms.uWaveCount.value = this.spectrum.activeWaveCount;
    this.material.uniforms.uUseFft.value = this.spectrum.fftEnabled ? 1.0 : 0.0;

    const oldGeo = this.mesh.geometry;
    this.mesh.geometry = createOceanGeometry(
      profile.oceanRadialSegments,
      profile.oceanAngularSegments
    );
    oldGeo.dispose();
  }

  public update(
    renderer: THREE.WebGLRenderer,
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number,
    delta?: number
  ): void {
    this.spectrum.update(renderer, state, time);
    this.foam.update(renderer, this.spectrum, state, time, delta);

    computeSunDirection(state.sunElevation, state.sunAzimuth, this.sunDir);
    kelvinToTint(state.colorTemperature, this.colorTint);
    this.windDirVec.set(
      Math.sin(state.windDirection),
      Math.cos(state.windDirection)
    );

    const u = this.material.uniforms;
    u.uTime.value = time;
    u.uCameraPos.value.copy(cameraPos);
    u.uSunDir.value.copy(this.sunDir);
    u.uSunIntensity.value = state.sunIntensity;
    u.uSkyTurbidity.value = state.skyTurbidity;
    u.uCloudCoverage.value = state.cloudCoverage;
    u.uCloudDensity.value = state.cloudDensity;
    u.uCloudSpeed.value = state.cloudSpeed;
    u.uFogDensity.value = state.fogDensity;
    u.uVisibility.value = state.visibility;
    u.uWindSpeed.value = state.windSpeed;
    u.uWindDir.value.copy(this.windDirVec);
    u.uWaveHeight.value = state.waveHeight;
    u.uSurfaceRoughness.value = state.surfaceRoughness;
    u.uFoamCoverage.value = this.foam.effectiveCoverage;
    u.uRainIntensity.value = state.rainIntensity;
    u.uWaterAbsorption.value.copy(state.waterAbsorption);
    u.uWaterScattering.value.copy(state.waterScattering);
    u.uWaterTurbidity.value = state.waterTurbidity;
    u.uColorTempTint.value.copy(this.colorTint);
    u.uLightningFlash.value = state.lightningFlash;
    u.uLightningDir.value.copy(state.lightningDirection);

    u.uUseFft.value = this.spectrum.fftEnabled ? 1.0 : 0.0;
    u.uFftDisp0.value = this.spectrum.dispTex0;
    u.uFftSlope0.value = this.spectrum.slopeTex0;
    u.uFftDisp1.value = this.spectrum.dispTex1;
    u.uFftSlope1.value = this.spectrum.slopeTex1;

    u.uRippleDetailTex.value = this.foam.rippleTexture;
    u.uFoamHistoryTex.value = this.foam.historyTexture;
    u.uFoamDetailTex.value = this.foam.detailTexture;

    u.uFoamDensity.value = state.foamDensity;
    u.uFoamBrightness.value = state.foamBrightness;
    u.uFoamOpacity.value = state.foamOpacity;
    u.uFoamMacroScale.value = state.foamMacroScale;
    u.uFoamMesoScale.value = state.foamMesoScale;
    u.uFoamMicroScale.value = state.foamMicroScale;
    u.uFoamBubbleSize.value = state.foamBubbleSize;
    u.uFoamPorosity.value = state.foamPorosity;
    u.uFoamEdgeSharpness.value = state.foamEdgeSharpness;
    u.uFoamDistortion.value = state.foamDistortion;
    u.uFoamFragmentation.value = state.foamFragmentation;
    u.uFoamNormalStrength.value = state.foamNormalStrength;
    u.uFoamRoughness.value = state.foamRoughness;
    u.uWhitecapThreshold.value = state.whitecapThreshold;
    u.uWhitecapIntensity.value = state.whitecapIntensity;
    u.uShoreFoamWidth.value = state.shoreFoamWidth;
    u.uShoreFoamIntensity.value = state.shoreFoamIntensity;
    u.uDebugView.value = state.debugView;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.spectrum.dispose();
    this.foam.dispose();
  }
}
