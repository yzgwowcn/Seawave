import * as THREE from 'three';
import breakersGlsl from '../shaders/breakers.glsl';
import noiseGlsl from '../shaders/noise.glsl';
import lightingGlsl from '../shaders/lighting.glsl';
import wavesGlsl from '../shaders/waves.glsl';
import cloudMapGlsl from '../shaders/cloudMap.glsl';
import coastSdfGlsl from '../shaders/coastSdf.glsl';
import foamGlsl from '../shaders/foam.glsl';
import oceanVertGlsl from '../shaders/ocean.vert.glsl';
import arrivalGlsl from '../shaders/arrival.frag.glsl';
import oceanFragGlsl from '../shaders/ocean.frag.glsl';
import {
  EnvironmentState,
  computeSunDirection,
  kelvinToTint,
} from '../environment/EnvironmentState';
import { QualityProfile, QUALITY_PROFILES } from '../core/QualityManager';
import { createOceanGeometry } from './OceanGeometry';
import { MAX_GERSTNER_WAVES, WaveSpectrum } from './WaveSpectrum';
import { FoamSystem } from './FoamSystem';
import { COASTAL_ROCKS, COAST_BOUNDS } from './CoastLayout';
import { WaveFrame } from './CoastalInteraction';
import { CoastShaderUniformBinding } from './Shoreline';

export interface TriangleFoldingAudit {
  totalTriangles: number;
  restDegenerateTriangles: number;
  validTriangles: number;
  foldedCount: number; // Jtri <= 0
  nearZeroCount: number; // 0 < Jtri < 0.05
  minJtri: number;
  p01Jtri: number;
  worstLocation: { x: number; z: number; jTri: number } | null;
}

const VERTEX_EXPORT_VERT = /* glsl */ `
  #define MAX_WAVES ${MAX_GERSTNER_WAVES}
  ${noiseGlsl}
  ${breakersGlsl}
  ${wavesGlsl}

  attribute float aVertIndex;
  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform float uMacroOn;
  uniform vec2 uExportSize;

  varying vec4 vOutPos;

  void main() {
    vec2 restXZ = position.xz;
    float camDist = length(restXZ - uCameraPos.xz);
    WaveSample ws = evaluateOceanWaves(restXZ, uTime, camDist);
    vec2 pXZ = restXZ + ws.displacement.xz * uMacroOn;
    vOutPos = vec4(pXZ.x, pXZ.y, restXZ.x, restXZ.y);

    float col = mod(aVertIndex, uExportSize.x);
    float row = floor(aVertIndex / uExportSize.x);
    vec2 uv = (vec2(col, row) + 0.5) / uExportSize;
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
    gl_PointSize = 1.0;
  }
`;

const VERTEX_EXPORT_FRAG = /* glsl */ `
  precision highp float;
  varying vec4 vOutPos;
  void main() {
    gl_FragColor = vOutPos;
  }
`;

/**
 * Primary Physically-Based Ocean Rendering System (Seawave V4.2).
 * Separates spectrum update -> WaveFrame handoff -> coastal interaction -> global foam ->
 * unified shader uniform binding so all subsystems share the exact same single-frame wave state.
 */
export class Ocean {
  public readonly mesh: THREE.Mesh;
  public readonly spectrum: WaveSpectrum;
  public readonly foam: FoamSystem;

  private readonly material: THREE.ShaderMaterial;
  get sprayUniforms(){return this.material.uniforms;}
  private readonly fallbackBlackTex: THREE.DataTexture;
  private readonly sunDir = new THREE.Vector3();
  private readonly colorTint = new THREE.Color();
  private readonly windDirVec = new THREE.Vector2();
  private readonly waveFrame: WaveFrame;
  private readonly fftStrength = 0.85;
  private readonly rockUniforms: THREE.Vector4[];

  constructor(supportsFloatRT: boolean, profile: QualityProfile) {
    this.spectrum = new WaveSpectrum(supportsFloatRT, QUALITY_PROFILES.high.fftSize);
    this.spectrum.setMode(profile.useFftOcean, profile.gerstnerWaveCount);
    this.foam = new FoamSystem(supportsFloatRT, profile.foamSimSize);

    this.fallbackBlackTex = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 0]),
      1,
      1,
      THREE.RGBAFormat
    );
    this.fallbackBlackTex.needsUpdate = true;

    this.rockUniforms = COASTAL_ROCKS.map(
      (r) => new THREE.Vector4(r.x, r.z, r.radius, r.height)
    );
    while (this.rockUniforms.length < 4) {
      this.rockUniforms.push(new THREE.Vector4(0, 0, 0, 0));
    }

    this.waveFrame = {
      wavesA: this.spectrum.wavesA,
      wavesB: this.spectrum.wavesB,
      waveCount: this.spectrum.activeWaveCount,
      fftEnabled: this.spectrum.fftEnabled,
      fftDisp0: this.spectrum.dispTex0,
      fftSlope0: this.spectrum.slopeTex0,
      fftDisp1: this.spectrum.dispTex1,
      fftSlope1: this.spectrum.slopeTex1,
      fftPrevDisp0: this.spectrum.prevDispTex0,
      fftPrevDisp1: this.spectrum.prevDispTex1,
      fftPrevDt: this.spectrum.prevFftDt,
      fftStrength: this.fftStrength,
      waveGroupStrength: 0.58,
      waveGroupScale: 1.0,
      crestSharpness: 0.68,
      waveAsymmetry: 0.56,
      enableMacroWave: true,
      time: 0,
      cameraPos: new THREE.Vector3(0, 2.15, 10),
    };

    const vertexShader = [
      `#define MAX_WAVES ${MAX_GERSTNER_WAVES}`,
      noiseGlsl,
      breakersGlsl,
      wavesGlsl,
      oceanVertGlsl,
    ].join('\n');

    const fragmentShader = [
      `#define MAX_WAVES ${MAX_GERSTNER_WAVES}`,
      `#define IS_OCEAN_FRAGMENT 1`,
      noiseGlsl,
      lightingGlsl,
      breakersGlsl,
      wavesGlsl,
      coastSdfGlsl,
      foamGlsl,
      cloudMapGlsl,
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
        uCloudMap: { value: this.fallbackBlackTex },
        uCloudBase: { value: 1280 },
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
        uFftStrength: { value: this.fftStrength },

        // High-frequency spectral ripple & foam detail textures
        uRippleDetailTex: { value: this.foam.rippleTexture },

        // Global Foam, Thickness, 3-Stage Lifecycle & Subsurface Bubbles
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

        // V4.2 Coastal Rock SDF & Local Coastal Interaction Textures
        uCoastBoundsMin: {
          value: new THREE.Vector2(COAST_BOUNDS.minX, COAST_BOUNDS.minZ),
        },
        uCoastBoundsSize: {
          value: new THREE.Vector2(COAST_BOUNDS.sizeX, COAST_BOUNDS.sizeZ),
        },
        uRockSdfAtlas: { value: this.fallbackBlackTex },
        uSdfHeightParamsA: { value: new THREE.Vector4(-2.2, -0.6, 0.8, 0.96) },
        uSdfHeightParamsB: { value: new THREE.Vector4(7, 27, 31, 1.5) },
        uSdfAtlasInfo: { value: new THREE.Vector4(8, 4, 0.5 / 480, 0.5 / 320) },
        uCoastEncoded: { value: 0.0 },
        uResponse: { value: null },
        uIrradiance: { value: null },
        uProjected: { value: 0 },
        uCoastSurfaceTex: { value: this.fallbackBlackTex },
        uCoastPrevSurfaceTex: { value: this.fallbackBlackTex },
        uCoastRiseTex: { value: this.fallbackBlackTex },
        uCoastFlowImpactTex: { value: this.fallbackBlackTex },
        uCoastRockFoamTex: { value: this.fallbackBlackTex },
        uCoastWetMemoryTex: { value: this.fallbackBlackTex },
        uUseLocalCoastFoam: { value: 1.0 },
        uEnableCoastFoam: { value: 1.0 },
        uPauseFoamInjection: { value: 0.0 },
        uUnderwaterRockSteps: { value: profile.underwaterRockSteps },
        uEnableUnderwaterRockRefraction: { value: 1.0 },
        uCoastSliceHeight: { value: 0.05 },
        uCoastHistoryChannel: { value: 0.0 },
        uCoastFoamDiagMode: { value: 0.0 },
        uCoastDelta: { value: 1 / 60 },

        // Coastal rocks & Diagnostic Debug Views / Feature Switches
        uRocks: { value: this.rockUniforms },
        uDebugView: { value: 0 },
        uNoiseOctaves: { value: 4 },
        uGridCounts: { value: new THREE.Vector3(3, 2, 3) },
        uDebugFlagsA: { value: new THREE.Vector4(1, 1, 1, 1) },
        uDebugFlagsB: { value: new THREE.Vector4(1, 1, 1, 1) },
        uDebugFlagsC: { value: new THREE.Vector4(1, 1, 0, 0) },
      },
    });

    const geometry = createOceanGeometry(
      profile.oceanRadialSegments,
      profile.oceanAngularSegments
    );

    if (!!profile.mobileLite) this.material.defines.SEAWAVE_LIGHT_SHADER=1;
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  // Qinghai has no debug controls and always enables local foam and refraction.
  useBackgroundShader() {
    this.material.defines.SEAWAVE_BACKGROUND = 1;
    if (this.material.defines.SEAWAVE_LIGHT_SHADER) {
      this.material.defines.SURFACE_NOISE_TILE = 1;
      this.material.uniforms.uSurfaceNoise = {value:this.foam.createNoiseTile()};
    }
    this.material.needsUpdate = true;
  }

  private preview?: THREE.ShaderMaterial;
  get refining() { return !!this.preview; }

  // Keep the actual geometry, uniforms and foam history throughout startup.
  beginPreview() {
    this.mesh.material = this.preview = new THREE.ShaderMaterial({
      uniforms: this.material.uniforms, defines: {...this.material.defines},
      transparent: true, depthWrite: true, vertexShader: this.material.vertexShader,
      fragmentShader: [`#define MAX_WAVES ${MAX_GERSTNER_WAVES}`, noiseGlsl,
        lightingGlsl, breakersGlsl, wavesGlsl, cloudMapGlsl, arrivalGlsl].join('\n'),
    });
  }

  finishPreview() {
    if (!this.preview) return;
    this.mesh.material = this.material;
    this.preview.dispose();
    this.preview = undefined;
  }

  // Compile diagnostics on first use and reuse the program across all views.
  public setDiagnosticMode(enabled: boolean): void {
    if (Boolean(this.material.defines.SEAWAVE_DIAGNOSTICS) === enabled) return;
    if (enabled) this.material.defines.SEAWAVE_DIAGNOSTICS = 1;
    else delete this.material.defines.SEAWAVE_DIAGNOSTICS;
    this.material.needsUpdate = true;
  }

  public setCloudMap(texture: THREE.Texture, visible: boolean): void {
    this.material.uniforms.uCloudMap.value = visible ? texture : this.fallbackBlackTex;
  }

  public applyQuality(profile: QualityProfile): void {
    if (Boolean(this.material.defines.SEAWAVE_LIGHT_SHADER)!==(!!profile.mobileLite)) {
      if(!!profile.mobileLite) this.material.defines.SEAWAVE_LIGHT_SHADER=1;
      else delete this.material.defines.SEAWAVE_LIGHT_SHADER;
      this.material.needsUpdate=true;
    }
    this.spectrum.setMode(profile.useFftOcean, profile.gerstnerWaveCount);
    this.foam.setSimulationResolution(profile.foamSimSize);
    this.material.uniforms.uWaveCount.value = this.spectrum.activeWaveCount;
    this.material.uniforms.uUseFft.value = this.spectrum.fftEnabled ? 1.0 : 0.0;
    this.material.uniforms.uMicroNormalQuality.value = profile.microNormalQuality;
    this.material.uniforms.uUnderwaterRockSteps.value = profile.underwaterRockSteps;

    const oldGeo = this.mesh.geometry;
    this.mesh.geometry = createOceanGeometry(
      profile.oceanRadialSegments,
      profile.oceanAngularSegments
    );
    oldGeo.dispose();
  }

  /**
   * Step 1 of Ocean frame update: advance wave spectrum & FFT cascades,
   * and populate reusable WaveFrame shared by CoastalInteraction & RockSplash.
   */
  public prepareWaveFrame(
    renderer: THREE.WebGLRenderer,
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number,
    perfMonitor?: {
      beginGpuPass: (p: 'oceanGeometry') => void;
      endGpuPass: (p: 'oceanGeometry') => void;
    },
    advanceFft = true
  ): WaveFrame {
    perfMonitor?.beginGpuPass('oceanGeometry');
    this.spectrum.update(renderer, state, time, advanceFft);
    perfMonitor?.endGpuPass('oceanGeometry');

    this.waveFrame.wavesA = this.spectrum.wavesA;
    this.waveFrame.wavesB = this.spectrum.wavesB;
    this.waveFrame.waveCount = this.spectrum.activeWaveCount;
    this.waveFrame.fftEnabled = this.spectrum.fftEnabled;
    this.waveFrame.fftDisp0 = this.spectrum.dispTex0;
    this.waveFrame.fftSlope0 = this.spectrum.slopeTex0;
    this.waveFrame.fftDisp1 = this.spectrum.dispTex1;
    this.waveFrame.fftSlope1 = this.spectrum.slopeTex1;
    this.waveFrame.fftPrevDisp0 = this.spectrum.prevDispTex0;
    this.waveFrame.fftPrevDisp1 = this.spectrum.prevDispTex1;
    this.waveFrame.fftPrevDt = this.spectrum.prevFftDt;
    this.waveFrame.fftStrength = this.fftStrength;
    this.waveFrame.waveGroupStrength = state.waveGroupStrength;
    this.waveFrame.waveGroupScale = state.waveGroupScale;
    this.waveFrame.crestSharpness = state.crestSharpness;
    this.waveFrame.waveAsymmetry = state.waveAsymmetry;
    this.waveFrame.enableMacroWave = state.enableMacroWave;
    this.waveFrame.time = time;
    this.waveFrame.cameraPos.copy(cameraPos);

    return this.waveFrame;
  }

  /**
   * Step 2 of Ocean frame update: advance global 160m open-ocean & beach-swash foam history.
   */
  public updateGlobalFoam(
    renderer: THREE.WebGLRenderer,
    state: EnvironmentState,
    time: number,
    delta?: number,
    perfMonitor?: {
      beginGpuPass: (p: 'foamSim') => void;
      endGpuPass: (p: 'foamSim') => void;
    }
  ): void {
    perfMonitor?.beginGpuPass('foamSim');
    this.foam.update(
      renderer,
      this.spectrum,
      state,
      time,
      delta,
      this.fftStrength
    );
    perfMonitor?.endGpuPass('foamSim');
  }

  /**
   * Step 3 of Ocean frame update: bind latest global foam + coastal interaction textures & uniforms.
   */
  public syncUniforms(
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number,
    delta = 1 / 60,
    coastBinding?: CoastShaderUniformBinding
  ): void {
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
    u.uCloudBase.value = state.cloudProfile.base + .29*state.cloudProfile.depth;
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
    u.uFftStrength.value = this.fftStrength;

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

    // Bind V4.2 coastal outputs & controls
    u.uEnableCoastFoam.value = state.enableCoastFoam ? 1.0 : 0.0;
    u.uPauseFoamInjection.value = state.pauseFoamInjection ? 1.0 : 0.0;
    u.uEnableUnderwaterRockRefraction.value = state.enableUnderwaterRockRefraction
      ? 1.0
      : 0.0;
    u.uCoastSliceHeight.value = state.coastSliceHeight;
    u.uCoastHistoryChannel.value = state.coastHistoryChannel;
    u.uCoastFoamDiagMode.value = state.coastFoamDiagMode;
    if (delta > 0.0001) {
      u.uCoastDelta.value = delta;
    }

    if (coastBinding) {
      u.uCoastBoundsMin.value.copy(coastBinding.boundsMin);
      u.uCoastBoundsSize.value.copy(coastBinding.boundsSize);
      u.uRockSdfAtlas.value = coastBinding.sdfAtlas;
      u.uSdfHeightParamsA.value.copy(coastBinding.heightParamsA);
      u.uSdfHeightParamsB.value.copy(coastBinding.heightParamsB);
      u.uSdfAtlasInfo.value.copy(coastBinding.atlasInfo);
      u.uCoastEncoded.value = coastBinding.encoded;
      u.uResponse.value = coastBinding.outputs.waves;
      u.uIrradiance.value = coastBinding.outputs.irradiance;
      u.uProjected.value = coastBinding.outputs.irradiance ? 1 : 0;
      u.uCoastSurfaceTex.value = coastBinding.outputs.surface;
      u.uCoastPrevSurfaceTex.value = coastBinding.outputs.prevSurface;
      u.uCoastRiseTex.value = coastBinding.outputs.riseState;
      u.uCoastFlowImpactTex.value = coastBinding.outputs.flowImpact;
      u.uCoastRockFoamTex.value = coastBinding.outputs.rockFoam;
      u.uCoastWetMemoryTex.value = coastBinding.outputs.wetMemory;
    }

    this.setDiagnosticMode(state.debugView > 0);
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

  /**
   * Backwards-compatible convenience wrapper executing all 3 Ocean update phases.
   */
  public update(
    renderer: THREE.WebGLRenderer,
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number,
    delta?: number,
    perfMonitor?: {
      beginGpuPass: (p: 'oceanGeometry' | 'foamSim') => void;
      endGpuPass: (p: 'oceanGeometry' | 'foamSim') => void;
    },
    coastBinding?: CoastShaderUniformBinding
  ): void {
    this.prepareWaveFrame(renderer, state, cameraPos, time, perfMonitor);
    this.updateGlobalFoam(renderer, state, time, delta, perfMonitor);
    this.syncUniforms(state, cameraPos, time, delta ?? 1 / 60, coastBinding);
  }

  /**
   * Test-only offline GPU vertex readback evaluating exact signed triangle area ratio
   * Jtri = area2(p0, p1, p2) / area2(q0, q1, q2) over every triangle in the actual Ocean mesh
   * (Section 4.2 & A07). Never called in the real-time render loop!
   */
  public measureActualTriangleFolding(
    renderer: THREE.WebGLRenderer,
    state: EnvironmentState,
    cameraPos: THREE.Vector3,
    time: number
  ): TriangleFoldingAudit {
    const geo = this.mesh.geometry;
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    const idxAttr = geo.index;
    const vertCount = posAttr.count;
    const texW = 256;
    const texH = Math.ceil(vertCount / texW);

    const exportGeo = new THREE.BufferGeometry();
    exportGeo.setAttribute('position', posAttr);
    const vertIndices = new Float32Array(vertCount);
    for (let i = 0; i < vertCount; i++) vertIndices[i] = i;
    exportGeo.setAttribute(
      'aVertIndex',
      new THREE.BufferAttribute(vertIndices, 1)
    );

    const exportMat = new THREE.ShaderMaterial({
      vertexShader: VERTEX_EXPORT_VERT,
      fragmentShader: VERTEX_EXPORT_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uTime: { value: time },
        uCameraPos: { value: cameraPos.clone() },
        uWaveHeight: { value: state.waveHeight },
        uMacroOn: { value: state.enableMacroWave ? 1.0 : 0.0 },
        uExportSize: { value: new THREE.Vector2(texW, texH) },
        uWavesA: { value: this.spectrum.wavesA },
        uWavesB: { value: this.spectrum.wavesB },
        uWaveCount: { value: this.spectrum.activeWaveCount },
        uUseFft: { value: this.spectrum.fftEnabled ? 1.0 : 0.0 },
        uFftDisp0: { value: this.spectrum.dispTex0 },
        uFftSlope0: { value: this.spectrum.slopeTex0 },
        uFftDisp1: { value: this.spectrum.dispTex1 },
        uFftSlope1: { value: this.spectrum.slopeTex1 },
        uFftStrength: { value: this.fftStrength },
        uWaveGroupStrength: { value: state.waveGroupStrength },
        uWaveGroupScale: { value: state.waveGroupScale },
        uCrestSharpness: { value: state.crestSharpness },
        uWaveAsymmetry: { value: state.waveAsymmetry },
        uRocks: { value: this.rockUniforms },
      },
    });

    const rt = new THREE.WebGLRenderTarget(texW, texH, {
      type: THREE.FloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });

    const pts = new THREE.Points(exportGeo, exportMat);
    pts.frustumCulled = false;
    const tmpScene = new THREE.Scene();
    tmpScene.add(pts);
    const tmpCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(rt);
    renderer.clear(true, false, false);
    renderer.render(tmpScene, tmpCam);

    const pixels = new Float32Array(texW * texH * 4);
    const gl = renderer.getContext() as WebGL2RenderingContext;
    gl.readPixels(0, 0, texW, texH, gl.RGBA, gl.FLOAT, pixels);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;

    exportGeo.dispose();
    exportMat.dispose();
    rt.dispose();

    const triCount = idxAttr ? idxAttr.count / 3 : Math.floor(vertCount / 3);
    let restDegenerate = 0;
    let foldedCount = 0;
    let nearZeroCount = 0;
    let minJtri = Infinity;
    let worstLocation: TriangleFoldingAudit['worstLocation'] = null;
    const jValues: number[] = [];

    const area2 = (
      ax: number,
      az: number,
      bx: number,
      bz: number,
      cx: number,
      cz: number
    ) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);

    for (let t = 0; t < triCount; t++) {
      const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
      const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

      const p0x = pixels[i0 * 4];
      const p0z = pixels[i0 * 4 + 1];
      const q0x = pixels[i0 * 4 + 2];
      const q0z = pixels[i0 * 4 + 3];

      const p1x = pixels[i1 * 4];
      const p1z = pixels[i1 * 4 + 1];
      const q1x = pixels[i1 * 4 + 2];
      const q1z = pixels[i1 * 4 + 3];

      const p2x = pixels[i2 * 4];
      const p2z = pixels[i2 * 4 + 1];
      const q2x = pixels[i2 * 4 + 2];
      const q2z = pixels[i2 * 4 + 3];

      const e01 = (q1x - q0x) * (q1x - q0x) + (q1z - q0z) * (q1z - q0z);
      const e12 = (q2x - q1x) * (q2x - q1x) + (q2z - q1z) * (q2z - q1z);
      const e20 = (q0x - q2x) * (q0x - q2x) + (q0z - q2z) * (q0z - q2z);
      const maxEdgeSq = Math.max(e01, e12, e20);
      const aQ = area2(q0x, q0z, q1x, q1z, q2x, q2z);

      if (Math.abs(aQ) <= 1e-6 * Math.max(maxEdgeSq, 1e-8)) {
        restDegenerate++;
        continue;
      }

      const aP = area2(p0x, p0z, p1x, p1z, p2x, p2z);
      const jTri = aP / aQ;
      jValues.push(jTri);

      if (jTri <= 0) foldedCount++;
      else if (jTri < 0.05) nearZeroCount++;

      if (jTri < minJtri) {
        minJtri = jTri;
        worstLocation = {
          x: Number(((p0x + p1x + p2x) / 3).toFixed(2)),
          z: Number(((p0z + p1z + p2z) / 3).toFixed(2)),
          jTri: Number(jTri.toFixed(4)),
        };
      }
    }

    jValues.sort((a, b) => a - b);
    const p01Idx = Math.max(
      0,
      Math.min(jValues.length - 1, Math.floor(jValues.length * 0.01))
    );

    return {
      totalTriangles: triCount,
      restDegenerateTriangles: restDegenerate,
      validTriangles: jValues.length,
      foldedCount,
      nearZeroCount,
      minJtri: jValues.length > 0 ? Number(minJtri.toFixed(4)) : 1,
      p01Jtri: jValues.length > 0 ? Number(jValues[p01Idx].toFixed(4)) : 1,
      worstLocation,
    };
  }

  public dispose(): void {
    this.finishPreview();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.fallbackBlackTex.dispose();
    this.spectrum.dispose();
    this.foam.dispose();
  }
}
