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
    this.foam = new FoamSystem(supportsFloatRT, profile.foamSimSize);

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

        // Multi-scale waves & V4.1 Wave Dynamics
        uWavesA: { value: this.spectrum.wavesA },
        uWavesB: { value: this.spectrum.wavesB },
        uWaveCount: { value: this.spectrum.activeWaveCount },
        uWaveGroupStrength: { value: 0.58 },
        uWaveGroupScale: { value: 1.0 },
        uCrestSharpness: { value: 0.68 },
        uWaveAsymmetry: { value: 0.56 },
        uWaveShadowStrength: { value: 0.72 },
        uCrestTransmission: { value: 0.92 },

        // V4.1 Ocean Surface Micro-Normals, Stochastic Tiling & Spatial Wind
        uMicroNormalStrength: { value: 1.0 },
        uMicroNormalScale: { value: 1.0 },
        uNormalDirectionSpread: { value: 0.58 },
        uNormalAnisotropy: { value: 1.26 },
        uNormalWarpStrength: { value: 0.58 },
        uNormalWarpScale: { value: 1.0 },
        uStochasticSampling: { value: 1.0 },
        uLocalWindStrength: { value: 0.68 },
        uLocalWindScale: { value: 1.0 },
        uNormalVariance: { value: 1.0 },
        uSpecularFiltering: { value: 1.0 },
        uMicroNormalQuality: { value: profile.microNormalQuality },

        // V4.1.1 Close-Range Micro-Detail Physical Uniforms
        uMicroDetailStrength: { value: 1.15 },
        uMicroDetailScale: { value: 1.0 },
        uMicroDetailFiltering: { value: 0.85 },
        uNormalVarianceStrength: { value: 1.0 },
        uDomainWarpStrength: { value: 0.36 },
        uSurfaceDetailSharpness: { value: 1.15 },

        // GPU FFT cascades
        uUseFft: { value: this.spectrum.fftEnabled ? 1.0 : 0.0 },
        uFftDisp0: { value: this.spectrum.dispTex0 },
        uFftSlope0: { value: this.spectrum.slopeTex0 },
        uFftDisp1: { value: this.spectrum.dispTex1 },
        uFftSlope1: { value: this.spectrum.slopeTex1 },
        uFftStrength: { value: 0.85 },

        // High-frequency spectral ripple & foam detail textures
        uRippleDetailTex: { value: this.foam.rippleTexture },

        // Multi-Tier Foam, Thickness, 3-Stage Lifecycle & Subsurface Bubbles
        uFoamHistoryTex: { value: this.foam.historyTexture },
        uFoamDetailTex: { value: this.foam.detailTexture },
        uFoamFieldOrigin: { value: this.foam.fieldOrigin },
        uFoamFieldSize: { value: this.foam.fieldSize },
        uFoamDensity: { value: 1.05 },
        uFoamThickness: { value: 1.0 },
        uFoamExtinction: { value: 2.65 },
        uFoamBrightness: { value: 0.94 },
        uFoamOpacity: { value: 0.95 },
        uFoamMacroScale: { value: 1.0 },
        uFoamMesoScale: { value: 1.0 },
        uFoamMicroScale: { value: 1.0 },
        uFoamBubbleSize: { value: 1.0 },
        uFoamPorosity: { value: 0.62 },
        uFoamEdgeSharpness: { value: 0.68 },
        uFoamDistortion: { value: 0.68 },
        uFreshFoamDuration: { value: 0.8 },
        uMatureFoamDuration: { value: 2.6 },
        uFoamFragmentation: { value: 0.72 },
        uFoamNormalStrength: { value: 0.82 },
        uFoamRoughness: { value: 0.80 },
        uWhitecapThreshold: { value: 0.68 },
        uWhitecapIntensity: { value: 0.55 },
        uShoreFoamWidth: { value: 1.0 },
        uShoreFoamIntensity: { value: 0.88 },
        uBubbleConcentration: { value: 0.88 },
        uBubbleScattering: { value: 1.05 },
        uBubbleDepth: { value: 0.85 },

        // Coastal rocks & Diagnostic Debug Views / 10 Feature Switches
        uRocks: { value: rockUniforms },
        uDebugView: { value: 0 },
        uDebugFlagsA: { value: new THREE.Vector4(1, 1, 1, 1) }, // macro, micro, layerA, layerB
        uDebugFlagsB: { value: new THREE.Vector4(1, 1, 1, 1) }, // layerC, spec, refl, refr
        uDebugFlagsC: { value: new THREE.Vector4(1, 1, 0, 0) }, // caustics, foam, _, _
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
    this.foam.setSimulationResolution(profile.foamSimSize);
    this.material.uniforms.uWaveCount.value = this.spectrum.activeWaveCount;
    this.material.uniforms.uUseFft.value = this.spectrum.fftEnabled ? 1.0 : 0.0;
    this.material.uniforms.uMicroNormalQuality.value = profile.microNormalQuality;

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
    delta?: number,
    perfMonitor?: {
      beginGpuPass: (p: 'oceanGeometry' | 'foamSim') => void;
      endGpuPass: (p: 'oceanGeometry' | 'foamSim') => void;
    }
  ): void {
    perfMonitor?.beginGpuPass('oceanGeometry');
    this.spectrum.update(renderer, state, time);
    perfMonitor?.endGpuPass('oceanGeometry');

    perfMonitor?.beginGpuPass('foamSim');
    this.foam.update(renderer, this.spectrum, state, time, delta);
    perfMonitor?.endGpuPass('foamSim');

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

    u.uWaveGroupStrength.value = state.waveGroupStrength;
    u.uWaveGroupScale.value = state.waveGroupScale;
    u.uCrestSharpness.value = state.crestSharpness;
    u.uWaveAsymmetry.value = state.waveAsymmetry;
    u.uWaveShadowStrength.value = state.waveShadowStrength;
    u.uCrestTransmission.value = state.crestTransmission;

    u.uMicroNormalStrength.value = state.microNormalStrength;
    u.uMicroNormalScale.value = state.microNormalScale;
    u.uNormalDirectionSpread.value = state.normalDirectionSpread;
    u.uNormalAnisotropy.value = state.normalAnisotropy;
    u.uNormalWarpStrength.value = state.normalWarpStrength;
    u.uNormalWarpScale.value = state.normalWarpScale;
    u.uStochasticSampling.value = state.stochasticSampling;
    u.uLocalWindStrength.value = state.localWindStrength;
    u.uLocalWindScale.value = state.localWindScale;
    u.uNormalVariance.value = state.normalVariance;
    u.uSpecularFiltering.value = state.specularFiltering;
    u.uMicroDetailStrength.value = state.microDetailStrength;
    u.uMicroDetailScale.value = state.microDetailScale;
    u.uMicroDetailFiltering.value = state.microDetailFiltering;
    u.uNormalVarianceStrength.value = state.normalVarianceStrength;
    u.uDomainWarpStrength.value = state.domainWarpStrength;
    u.uSurfaceDetailSharpness.value = state.surfaceDetailSharpness;

    u.uUseFft.value = this.spectrum.fftEnabled ? 1.0 : 0.0;
    u.uFftDisp0.value = this.spectrum.dispTex0;
    u.uFftSlope0.value = this.spectrum.slopeTex0;
    u.uFftDisp1.value = this.spectrum.dispTex1;
    u.uFftSlope1.value = this.spectrum.slopeTex1;

    u.uRippleDetailTex.value = this.foam.rippleTexture;
    u.uFoamHistoryTex.value = this.foam.historyTexture;
    u.uFoamDetailTex.value = this.foam.detailTexture;

    u.uFoamDensity.value = state.foamDensity;
    u.uFoamThickness.value = state.foamThickness;
    u.uFoamExtinction.value = state.foamExtinction;
    u.uFoamBrightness.value = state.foamBrightness;
    u.uFoamOpacity.value = state.foamOpacity;
    u.uFoamMacroScale.value = state.foamMacroScale;
    u.uFoamMesoScale.value = state.foamMesoScale;
    u.uFoamMicroScale.value = state.foamMicroScale;
    u.uFoamBubbleSize.value = state.foamBubbleSize;
    u.uFoamPorosity.value = state.foamPorosity;
    u.uFoamEdgeSharpness.value = state.foamEdgeSharpness;
    u.uFoamDistortion.value = state.foamDistortion;
    u.uFreshFoamDuration.value = state.freshFoamDuration;
    u.uMatureFoamDuration.value = state.matureFoamDuration;
    u.uFoamFragmentation.value = state.foamFragmentation;
    u.uFoamNormalStrength.value = state.foamNormalStrength;
    u.uFoamRoughness.value = state.foamRoughness;
    u.uWhitecapThreshold.value = state.whitecapThreshold;
    u.uWhitecapIntensity.value = state.whitecapIntensity;
    u.uShoreFoamWidth.value = state.shoreFoamWidth;
    u.uShoreFoamIntensity.value = state.shoreFoamIntensity;
    u.uBubbleConcentration.value = state.bubbleConcentration;
    u.uBubbleScattering.value = state.bubbleScattering;
    u.uBubbleDepth.value = state.bubbleDepth;

    u.uDebugView.value = state.debugView;
    this.material.wireframe = state.debugView === 21;
    u.uDebugFlagsA.value.set(
      state.enableMacroWave ? 1 : 0,
      state.enableMicroWave ? 1 : 0,
      state.enableNormalLayerA ? 1 : 0,
      state.enableNormalLayerB ? 1 : 0
    );
    u.uDebugFlagsB.value.set(
      state.enableNormalLayerC ? 1 : 0,
      state.enableSpecular ? 1 : 0,
      state.enableReflection ? 1 : 0,
      state.enableRefraction ? 1 : 0
    );
    u.uDebugFlagsC.value.set(
      state.enableCaustics ? 1 : 0,
      state.enableFoam ? 1 : 0,
      0,
      0
    );
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.spectrum.dispose();
    this.foam.dispose();
  }
}
