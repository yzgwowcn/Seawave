import * as THREE from 'three';
import {
  EnvironmentState,
  WeatherPresetName,
  cloneEnvironmentState,
} from './EnvironmentState';
import { CLOUD_KEYS } from './CloudProfiles';
import { WEATHER_PRESETS } from './WeatherPresets';

function smootherstep(t: number): number {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function windowEase(progress: number, start: number, end: number): number {
  if (end <= start) return progress >= end ? 1 : 0;
  return smootherstep((progress - start) / (end - start));
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export interface TransitionOptions {
  duration?: number;
}

/**
 * Manages continuous multi-stage weather transitions with physically distinct
 * response lags per subsystem (clouds -> lighting -> wind -> waves/foam -> swell -> rain).
 * Never resets wave phases or destroys scene resources.
 */
export class WeatherSystem {
  public readonly state: EnvironmentState;
  // Integrate in cloud coordinates. Changing the layer span or wind bearing
  // after a long session must not rescale the entire accumulated translation.
  public readonly cloudMotion = new THREE.Vector3();

  private currentPreset: WeatherPresetName;
  private fromState: EnvironmentState;
  private targetState: EnvironmentState;
  private transitionElapsed = 0;
  private transitionDuration = 0;
  private transitioning = false;

  private listeners: Array<(preset: WeatherPresetName) => void> = [];

  constructor(initialPreset: WeatherPresetName = 'sunny') {
    this.currentPreset = initialPreset;
    this.state = cloneEnvironmentState(WEATHER_PRESETS[initialPreset].state);
    this.fromState = cloneEnvironmentState(this.state);
    this.targetState = cloneEnvironmentState(this.state);
  }

  public get preset(): WeatherPresetName {
    return this.currentPreset;
  }

  public get isTransitioning(): boolean {
    return this.transitioning;
  }

  public get transitionProgress(): number {
    if (!this.transitioning || this.transitionDuration <= 0) return 1;
    return THREE.MathUtils.clamp(
      this.transitionElapsed / this.transitionDuration,
      0,
      1
    );
  }

  public onPresetChange(cb: (preset: WeatherPresetName) => void): () => void {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((fn) => fn !== cb);
    };
  }

  public setWeather(
    preset: WeatherPresetName,
    options: TransitionOptions = {}
  ): void {
    const meta = WEATHER_PRESETS[preset];
    if (!meta) return;

    this.currentPreset = preset;
    const duration = options.duration ?? 12;

    const lightningEnabled = this.state.lightningEnabled;
    const debugView = this.state.debugView;
    const debugSwitches = {
      enableMacroWave: this.state.enableMacroWave,
      enableMicroWave: this.state.enableMicroWave,
      enableNormalLayerA: this.state.enableNormalLayerA,
      enableNormalLayerB: this.state.enableNormalLayerB,
      enableNormalLayerC: this.state.enableNormalLayerC,
      enableSpecular: this.state.enableSpecular,
      enableReflection: this.state.enableReflection,
      enableRefraction: this.state.enableRefraction,
      enableCaustics: this.state.enableCaustics,
      enableFoam: this.state.enableFoam,
      enableCoastContact: this.state.enableCoastContact,
      enableCoastFlow: this.state.enableCoastFlow,
      enableCoastFoam: this.state.enableCoastFoam,
      enableCoastWetness: this.state.enableCoastWetness,
      enableCoastSplash: this.state.enableCoastSplash,
      enableUnderwaterRockRefraction: this.state.enableUnderwaterRockRefraction,
      pauseFoamInjection: this.state.pauseFoamInjection,
      coastImpactThreshold: this.state.coastImpactThreshold,
      coastImpactBandwidth: this.state.coastImpactBandwidth,
      coastFoamLifetime: this.state.coastFoamLifetime,
      coastWakeStrength: this.state.coastWakeStrength,
      coastWetDryTime: this.state.coastWetDryTime,
      coastSplashMultiplier: this.state.coastSplashMultiplier,
      coastSliceHeight: this.state.coastSliceHeight,
      coastHistoryChannel: this.state.coastHistoryChannel,
      coastFoamDiagMode: this.state.coastFoamDiagMode,
      useFftVelocity: this.state.useFftVelocity,
    };

    if (duration <= 0.001) {
      this.copyStateInto(meta.state, this.state);
      this.state.lightningEnabled = lightningEnabled;
      this.state.debugView = debugView;
      Object.assign(this.state, debugSwitches);
      this.fromState = cloneEnvironmentState(this.state);
      this.targetState = cloneEnvironmentState(this.state);
      this.transitioning = false;
      this.transitionElapsed = 0;
      this.transitionDuration = 0;
    } else {
      this.fromState = cloneEnvironmentState(this.state);
      this.targetState = cloneEnvironmentState(meta.state);
      this.targetState.lightningEnabled = lightningEnabled;
      this.targetState.debugView = debugView;
      Object.assign(this.targetState, debugSwitches);
      this.transitionElapsed = 0;
      this.transitionDuration = duration;
      this.transitioning = true;
    }

    for (const cb of this.listeners) {
      cb(preset);
    }
  }

  public captureSnapshot(): {
    preset: WeatherPresetName;
    cloudMotion: THREE.Vector3;
    state: EnvironmentState;
    fromState: EnvironmentState;
    targetState: EnvironmentState;
    transitionElapsed: number;
    transitionDuration: number;
    transitioning: boolean;
  } {
    return {
      preset: this.currentPreset,
      cloudMotion: this.cloudMotion.clone(),
      state: cloneEnvironmentState(this.state),
      fromState: cloneEnvironmentState(this.fromState),
      targetState: cloneEnvironmentState(this.targetState),
      transitionElapsed: this.transitionElapsed,
      transitionDuration: this.transitionDuration,
      transitioning: this.transitioning,
    };
  }

  public restoreSnapshot(snap: {
    preset: WeatherPresetName;
    cloudMotion: THREE.Vector3;
    state: EnvironmentState;
    fromState: EnvironmentState;
    targetState: EnvironmentState;
    transitionElapsed: number;
    transitionDuration: number;
    transitioning: boolean;
  }): void {
    this.currentPreset = snap.preset;
    this.cloudMotion.copy(snap.cloudMotion);
    this.copyStateInto(snap.state, this.state);
    this.fromState = cloneEnvironmentState(snap.fromState);
    this.targetState = cloneEnvironmentState(snap.targetState);
    this.transitionElapsed = snap.transitionElapsed;
    this.transitionDuration = snap.transitionDuration;
    this.transitioning = snap.transitioning;
    for (const cb of this.listeners) {
      cb(this.currentPreset);
    }
  }

  /**
   * Smoothly override an individual parameter without breaking active transitions.
   */
  public setOverride<K extends keyof EnvironmentState>(
    key: K,
    value: EnvironmentState[K]
  ): void {
    this.state[key] = value;
    this.targetState[key] = value;
    this.fromState[key] = value;
  }

  public setCloudParameter(key: keyof EnvironmentState['cloudProfile'], value: number) {
    // Preserve interpolation of all other parameters when editing one slider.
    for (const state of [this.state, this.fromState, this.targetState]) {
      state.cloudProfile[key] = value;
    }
  }

  public update(deltaSec: number): void {
    if (deltaSec <= 0) return;
    const { cloudSpeed, cloudProfile } = this.state;
    const travel = 38 * cloudSpeed * deltaSec;
    this.cloudMotion.x += travel / cloudProfile.span;
    this.cloudMotion.y += travel * 1.56 / 5400;
    this.cloudMotion.z += deltaSec * cloudSpeed * 0.032;
    if (!this.transitioning) return;

    this.transitionElapsed += deltaSec;
    const p = THREE.MathUtils.clamp(
      this.transitionElapsed / this.transitionDuration,
      0,
      1
    );

    const f = this.fromState;
    const t = this.targetState;
    const s = this.state;

    // 1. Sky & Clouds
    const darkening = t.cloudCoverage > f.cloudCoverage;
    const tCloud = darkening
      ? windowEase(p, 0.0, 0.68)
      : windowEase(p, 0.22, 0.95);

    for (const key of CLOUD_KEYS) {
      s.cloudProfile[key] = THREE.MathUtils.lerp(f.cloudProfile[key], t.cloudProfile[key], tCloud);
    }
    s.cloudCoverage = THREE.MathUtils.lerp(f.cloudCoverage, t.cloudCoverage, tCloud);
    s.cloudDensity = THREE.MathUtils.lerp(f.cloudDensity, t.cloudDensity, tCloud);
    s.skyTurbidity = THREE.MathUtils.lerp(f.skyTurbidity, t.skyTurbidity, tCloud);

    // 2. Solar geometry, exposure & color temperature
    const tLight = windowEase(p, 0.08, 0.84);
    s.sunElevation = THREE.MathUtils.lerp(f.sunElevation, t.sunElevation, tLight);
    s.sunAzimuth = THREE.MathUtils.lerp(f.sunAzimuth, t.sunAzimuth, tLight);
    s.sunIntensity = THREE.MathUtils.lerp(f.sunIntensity, t.sunIntensity, tLight);
    s.exposure = THREE.MathUtils.lerp(f.exposure, t.exposure, tLight);
    s.colorTemperature = THREE.MathUtils.lerp(
      f.colorTemperature,
      t.colorTemperature,
      tLight
    );

    // 3. Wind & surface capillary roughness / micro-normal response
    const tWind = windowEase(p, 0.14, 0.74);
    s.windSpeed = THREE.MathUtils.lerp(f.windSpeed, t.windSpeed, tWind);
    s.windDirection = lerpAngle(f.windDirection, t.windDirection, tWind);
    s.cloudSpeed = THREE.MathUtils.lerp(f.cloudSpeed, t.cloudSpeed, tWind);
    s.surfaceRoughness = THREE.MathUtils.lerp(
      f.surfaceRoughness,
      t.surfaceRoughness,
      tWind
    );
    s.microNormalStrength = THREE.MathUtils.lerp(f.microNormalStrength, t.microNormalStrength, tWind);
    s.localWindStrength = THREE.MathUtils.lerp(f.localWindStrength, t.localWindStrength, tWind);
    s.normalAnisotropy = THREE.MathUtils.lerp(f.normalAnisotropy, t.normalAnisotropy, tWind);
    s.normalDirectionSpread = THREE.MathUtils.lerp(f.normalDirectionSpread, t.normalDirectionSpread, tWind);
    s.microDetailStrength = THREE.MathUtils.lerp(f.microDetailStrength, t.microDetailStrength, tWind);
    s.microDetailScale = THREE.MathUtils.lerp(f.microDetailScale, t.microDetailScale, tWind);
    s.microDetailFiltering = THREE.MathUtils.lerp(f.microDetailFiltering, t.microDetailFiltering, tWind);
    s.normalVarianceStrength = THREE.MathUtils.lerp(f.normalVarianceStrength, t.normalVarianceStrength, tWind);
    s.domainWarpStrength = THREE.MathUtils.lerp(f.domainWarpStrength, t.domainWarpStrength, tWind);
    s.surfaceDetailSharpness = THREE.MathUtils.lerp(f.surfaceDetailSharpness, t.surfaceDetailSharpness, tWind);

    // 4. Wind waves, steepness, whitecaps, foam thickness, subsurface bubbles & spray
    const tWaves = windowEase(p, 0.24, 0.92);
    s.waveHeight = THREE.MathUtils.lerp(f.waveHeight, t.waveHeight, tWaves);
    s.waveSteepness = THREE.MathUtils.lerp(f.waveSteepness, t.waveSteepness, tWaves);
    s.windWaveAmplitude = THREE.MathUtils.lerp(f.windWaveAmplitude, t.windWaveAmplitude, tWaves);
    s.waveDirectionSpread = THREE.MathUtils.lerp(f.waveDirectionSpread, t.waveDirectionSpread, tWaves);
    s.waveGroupStrength = THREE.MathUtils.lerp(f.waveGroupStrength, t.waveGroupStrength, tWaves);
    s.crestSharpness = THREE.MathUtils.lerp(f.crestSharpness, t.crestSharpness, tWaves);
    s.waveAsymmetry = THREE.MathUtils.lerp(f.waveAsymmetry, t.waveAsymmetry, tWaves);
    s.waveShadowStrength = THREE.MathUtils.lerp(f.waveShadowStrength, t.waveShadowStrength, tWaves);
    s.crestTransmission = THREE.MathUtils.lerp(f.crestTransmission, t.crestTransmission, tWaves);

    s.foamCoverage = THREE.MathUtils.lerp(f.foamCoverage, t.foamCoverage, tWaves);
    s.foamDensity = THREE.MathUtils.lerp(f.foamDensity, t.foamDensity, tWaves);
    s.foamThickness = THREE.MathUtils.lerp(f.foamThickness, t.foamThickness, tWaves);
    s.foamExtinction = THREE.MathUtils.lerp(f.foamExtinction, t.foamExtinction, tWaves);
    s.foamBrightness = THREE.MathUtils.lerp(f.foamBrightness, t.foamBrightness, tWaves);
    s.foamPorosity = THREE.MathUtils.lerp(f.foamPorosity, t.foamPorosity, tWaves);
    s.foamLifetime = THREE.MathUtils.lerp(f.foamLifetime, t.foamLifetime, tWaves);
    s.foamAdvection = THREE.MathUtils.lerp(f.foamAdvection, t.foamAdvection, tWaves);
    s.whitecapThreshold = THREE.MathUtils.lerp(
      f.whitecapThreshold,
      t.whitecapThreshold,
      tWaves
    );
    s.whitecapIntensity = THREE.MathUtils.lerp(
      f.whitecapIntensity,
      t.whitecapIntensity,
      tWaves
    );
    s.shoreFoamWidth = THREE.MathUtils.lerp(
      f.shoreFoamWidth,
      t.shoreFoamWidth,
      tWaves
    );
    s.shoreFoamIntensity = THREE.MathUtils.lerp(
      f.shoreFoamIntensity,
      t.shoreFoamIntensity,
      tWaves
    );
    s.bubbleConcentration = THREE.MathUtils.lerp(f.bubbleConcentration, t.bubbleConcentration, tWaves);
    s.bubbleScattering = THREE.MathUtils.lerp(f.bubbleScattering, t.bubbleScattering, tWaves);
    s.bubbleLifetime = THREE.MathUtils.lerp(f.bubbleLifetime, t.bubbleLifetime, tWaves);
    s.bubbleDiffusion = THREE.MathUtils.lerp(f.bubbleDiffusion, t.bubbleDiffusion, tWaves);
    s.bubbleDepth = THREE.MathUtils.lerp(f.bubbleDepth, t.bubbleDepth, tWaves);
    s.sprayIntensity = THREE.MathUtils.lerp(f.sprayIntensity, t.sprayIntensity, tWaves);

    // 5. Large ocean swell (highest physical inertia!) & water optical clarity
    const tSwell = windowEase(p, 0.34, 1.0);
    s.swellStrength = THREE.MathUtils.lerp(f.swellStrength, t.swellStrength, tSwell);
    s.swellAmplitude = THREE.MathUtils.lerp(f.swellAmplitude, t.swellAmplitude, tSwell);
    s.swellDirection = lerpAngle(f.swellDirection, t.swellDirection, tSwell);
    s.waveLength = THREE.MathUtils.lerp(f.waveLength, t.waveLength, tSwell);
    s.waterTurbidity = THREE.MathUtils.lerp(f.waterTurbidity, t.waterTurbidity, tSwell);
    s.waterAbsorption.lerpVectors(f.waterAbsorption, t.waterAbsorption, tSwell);
    s.waterScattering.lerpColors(f.waterScattering, t.waterScattering, tSwell);

    // 6. Humidity, mist & visibility
    const tFog = windowEase(p, 0.18, 0.88);
    s.fogDensity = THREE.MathUtils.lerp(f.fogDensity, t.fogDensity, tFog);
    s.visibility = Math.exp(
      THREE.MathUtils.lerp(Math.log(f.visibility), Math.log(t.visibility), tFog)
    );

    // 7. Rain & lightning
    const rainIncreasing = t.rainIntensity > f.rainIntensity;
    const tRain = rainIncreasing
      ? windowEase(p, 0.42, 1.0)
      : windowEase(p, 0.0, 0.56);
    s.rainIntensity = THREE.MathUtils.lerp(f.rainIntensity, t.rainIntensity, tRain);
    s.rainDirection.lerpVectors(f.rainDirection, t.rainDirection, tWind);
    s.lightningFrequency = THREE.MathUtils.lerp(
      f.lightningFrequency,
      t.lightningFrequency,
      tRain
    );

    if (p >= 1) {
      this.transitioning = false;
    }
  }

  private copyStateInto(src: EnvironmentState, dst: EnvironmentState): void {
    dst.windSpeed = src.windSpeed;
    dst.windDirection = src.windDirection;
    dst.waveHeight = src.waveHeight;
    dst.waveLength = src.waveLength;
    dst.waveSteepness = src.waveSteepness;
    dst.swellStrength = src.swellStrength;
    dst.swellAmplitude = src.swellAmplitude;
    dst.swellDirection = src.swellDirection;
    dst.windWaveAmplitude = src.windWaveAmplitude;
    dst.waveDirectionSpread = src.waveDirectionSpread;
    dst.waveGroupStrength = src.waveGroupStrength;
    dst.waveGroupScale = src.waveGroupScale;
    dst.crestSharpness = src.crestSharpness;
    dst.waveAsymmetry = src.waveAsymmetry;
    dst.waveShadowStrength = src.waveShadowStrength;
    dst.crestTransmission = src.crestTransmission;

    dst.surfaceRoughness = src.surfaceRoughness;
    dst.microNormalStrength = src.microNormalStrength;
    dst.microNormalScale = src.microNormalScale;
    dst.normalDirectionSpread = src.normalDirectionSpread;
    dst.normalAnisotropy = src.normalAnisotropy;
    dst.normalWarpStrength = src.normalWarpStrength;
    dst.normalWarpScale = src.normalWarpScale;
    dst.stochasticSampling = src.stochasticSampling;
    dst.localWindStrength = src.localWindStrength;
    dst.localWindScale = src.localWindScale;
    dst.normalVariance = src.normalVariance;
    dst.specularFiltering = src.specularFiltering;
    dst.microDetailStrength = src.microDetailStrength;
    dst.microDetailScale = src.microDetailScale;
    dst.microDetailFiltering = src.microDetailFiltering;
    dst.normalVarianceStrength = src.normalVarianceStrength;
    dst.domainWarpStrength = src.domainWarpStrength;
    dst.surfaceDetailSharpness = src.surfaceDetailSharpness;

    dst.foamCoverage = src.foamCoverage;
    dst.foamDensity = src.foamDensity;
    dst.foamThickness = src.foamThickness;
    dst.foamExtinction = src.foamExtinction;
    dst.foamBrightness = src.foamBrightness;
    dst.foamOpacity = src.foamOpacity;
    dst.foamMacroScale = src.foamMacroScale;
    dst.foamMesoScale = src.foamMesoScale;
    dst.foamMicroScale = src.foamMicroScale;
    dst.foamBubbleSize = src.foamBubbleSize;
    dst.foamPorosity = src.foamPorosity;
    dst.foamEdgeSharpness = src.foamEdgeSharpness;
    dst.foamDistortion = src.foamDistortion;
    dst.freshFoamDuration = src.freshFoamDuration;
    dst.matureFoamDuration = src.matureFoamDuration;
    dst.foamLifetime = src.foamLifetime;
    dst.foamDecay = src.foamDecay;
    dst.foamAdvection = src.foamAdvection;
    dst.foamFragmentation = src.foamFragmentation;
    dst.foamNormalStrength = src.foamNormalStrength;
    dst.foamRoughness = src.foamRoughness;
    dst.whitecapThreshold = src.whitecapThreshold;
    dst.whitecapIntensity = src.whitecapIntensity;
    dst.shoreFoamWidth = src.shoreFoamWidth;
    dst.shoreFoamIntensity = src.shoreFoamIntensity;
    dst.bubbleConcentration = src.bubbleConcentration;
    dst.bubbleScattering = src.bubbleScattering;
    dst.bubbleLifetime = src.bubbleLifetime;
    dst.bubbleDiffusion = src.bubbleDiffusion;
    dst.bubbleDepth = src.bubbleDepth;
    dst.sprayIntensity = src.sprayIntensity;

    Object.assign(dst.cloudProfile, src.cloudProfile);
    dst.cloudCoverage = src.cloudCoverage;
    dst.cloudDensity = src.cloudDensity;
    dst.cloudSpeed = src.cloudSpeed;
    dst.sunElevation = src.sunElevation;
    dst.sunAzimuth = src.sunAzimuth;
    dst.sunIntensity = src.sunIntensity;
    dst.skyTurbidity = src.skyTurbidity;
    dst.fogDensity = src.fogDensity;
    dst.visibility = src.visibility;
    dst.rainIntensity = src.rainIntensity;
    dst.rainDirection.copy(src.rainDirection);
    dst.waterAbsorption.copy(src.waterAbsorption);
    dst.waterScattering.copy(src.waterScattering);
    dst.waterTurbidity = src.waterTurbidity;
    dst.exposure = src.exposure;
    dst.colorTemperature = src.colorTemperature;
    dst.lightningFrequency = src.lightningFrequency;
    dst.lightningFlash = src.lightningFlash;
    dst.lightningDirection.copy(src.lightningDirection);
  }
}
