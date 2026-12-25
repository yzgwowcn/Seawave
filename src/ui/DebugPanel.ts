import GUI from 'lil-gui';
import { OceanBackground } from '../OceanBackground';
import {
  EnvironmentState,
  OceanDebugView,
  QualitySetting,
} from '../environment/EnvironmentState';

const DEBUG_VIEW_OPTIONS: Record<string, OceanDebugView> = {
  'Normal Render (正常渲染)': 0,
  'Foam Generation Mask': 1,
  'Foam Density': 2,
  'Foam Porosity': 3,
  'Foam History': 4,
  'Wave Jacobian': 5,
  'Wave Curvature': 6,
  'Surface Normal': 7,
  'Surface Roughness': 8,
  'Water Depth': 9,
  'Shoreline Distance': 10,
};

/**
 * Toggleable lil-gui debug panel allowing real-time tuning of wind, waves,
 * the full 22-parameter V2 Foam System, 10 Shader Debug Views, sky/clouds,
 * rain, exposure, and quality tiers.
 */
export class DebugPanel {
  public readonly gui: GUI;
  public transitionDuration = 12;

  private visible = false;
  private readonly ocean: OceanBackground;
  private readonly syncIntervalId: number;

  private readonly params = {
    debugView: 0 as OceanDebugView,

    // Wind & Waves
    windSpeed: 5.2,
    windDirectionDeg: 28,
    waveHeight: 0.82,
    waveSteepness: 0.46,
    swellStrength: 0.78,

    // Dedicated Foam Debug Group (all 22 requested parameters)
    foamCoverage: 0.34,
    foamDensity: 1.05,
    foamBrightness: 0.94,
    foamOpacity: 0.93,
    foamMacroScale: 1.0,
    foamMesoScale: 1.0,
    foamMicroScale: 1.0,
    foamBubbleSize: 1.0,
    foamPorosity: 0.62,
    foamEdgeSharpness: 0.72,
    foamDistortion: 0.68,
    foamLifetime: 1.0,
    foamDecay: 1.0,
    foamAdvection: 1.0,
    foamFragmentation: 0.72,
    foamNormalStrength: 0.78,
    foamRoughness: 0.78,
    whitecapThreshold: 0.68,
    whitecapIntensity: 0.55,
    shoreFoamWidth: 1.0,
    shoreFoamIntensity: 0.88,
    sprayIntensity: 0.06,

    // Sky & Atmosphere
    sunElevation: 19.5,
    sunAzimuth: -10,
    cloudCoverage: 0.28,
    cloudDensity: 0.62,
    rainIntensity: 0,
    fogDensity: 0.14,
    exposure: 1.03,
    colorTemperature: 5750,
    transitionDuration: 12,
    quality: 'auto' as QualitySetting,
    lightningEnabled: true,
    lensDropsEnabled: false,
    triggerLightning: () => {},
  };

  constructor(ocean: OceanBackground) {
    this.ocean = ocean;
    this.gui = new GUI({ title: 'Seawave 环境与泡沫调试 (V2)', width: 310 });
    this.gui.domElement.classList.add('sw-gui-hidden');

    this.syncFromState();
    this.params.quality = ocean.experience.quality.setting;
    this.params.triggerLightning = () => this.ocean.triggerLightning();

    const setState = <K extends keyof EnvironmentState>(
      key: K,
      value: EnvironmentState[K]
    ) => {
      this.ocean.experience.weather.setOverride(key, value);
    };

    // Top-level Debug View switcher
    const diagFolder = this.gui.addFolder('诊断视图 Debug View');
    diagFolder
      .add(this.params, 'debugView', DEBUG_VIEW_OPTIONS)
      .name('Shader 阶段输出')
      .onChange((v: OceanDebugView) => this.ocean.setDebugView(Number(v) as OceanDebugView));

    // Dedicated 22-parameter Foam Debug Group
    const foamFolder = this.gui.addFolder('海浪泡沫系统 Foam');
    foamFolder
      .add(this.params, 'foamCoverage', 0, 1.5, 0.02)
      .name('foamCoverage')
      .onChange((v: number) => this.ocean.setFoamCoverage(v));
    foamFolder
      .add(this.params, 'foamDensity', 0.2, 2.0, 0.02)
      .name('foamDensity')
      .onChange((v: number) => setState('foamDensity', v));
    foamFolder
      .add(this.params, 'foamBrightness', 0.4, 1.4, 0.02)
      .name('foamBrightness')
      .onChange((v: number) => setState('foamBrightness', v));
    foamFolder
      .add(this.params, 'foamOpacity', 0.2, 1.0, 0.01)
      .name('foamOpacity')
      .onChange((v: number) => setState('foamOpacity', v));
    foamFolder
      .add(this.params, 'foamMacroScale', 0.4, 2.5, 0.02)
      .name('foamMacroScale')
      .onChange((v: number) => setState('foamMacroScale', v));
    foamFolder
      .add(this.params, 'foamMesoScale', 0.4, 2.5, 0.02)
      .name('foamMesoScale')
      .onChange((v: number) => setState('foamMesoScale', v));
    foamFolder
      .add(this.params, 'foamMicroScale', 0.4, 2.5, 0.02)
      .name('foamMicroScale')
      .onChange((v: number) => setState('foamMicroScale', v));
    foamFolder
      .add(this.params, 'foamBubbleSize', 0.4, 2.0, 0.02)
      .name('foamBubbleSize')
      .onChange((v: number) => setState('foamBubbleSize', v));
    foamFolder
      .add(this.params, 'foamPorosity', 0.0, 1.0, 0.02)
      .name('foamPorosity')
      .onChange((v: number) => setState('foamPorosity', v));
    foamFolder
      .add(this.params, 'foamEdgeSharpness', 0.1, 1.0, 0.02)
      .name('foamEdgeSharpness')
      .onChange((v: number) => setState('foamEdgeSharpness', v));
    foamFolder
      .add(this.params, 'foamDistortion', 0.0, 1.5, 0.02)
      .name('foamDistortion')
      .onChange((v: number) => setState('foamDistortion', v));
    foamFolder
      .add(this.params, 'foamLifetime', 0.3, 2.5, 0.05)
      .name('foamLifetime')
      .onChange((v: number) => setState('foamLifetime', v));
    foamFolder
      .add(this.params, 'foamDecay', 0.3, 2.5, 0.05)
      .name('foamDecay')
      .onChange((v: number) => setState('foamDecay', v));
    foamFolder
      .add(this.params, 'foamAdvection', 0.0, 2.5, 0.05)
      .name('foamAdvection')
      .onChange((v: number) => setState('foamAdvection', v));
    foamFolder
      .add(this.params, 'foamFragmentation', 0.0, 1.2, 0.02)
      .name('foamFragmentation')
      .onChange((v: number) => setState('foamFragmentation', v));
    foamFolder
      .add(this.params, 'foamNormalStrength', 0.0, 1.5, 0.02)
      .name('foamNormalStrength')
      .onChange((v: number) => setState('foamNormalStrength', v));
    foamFolder
      .add(this.params, 'foamRoughness', 0.3, 0.98, 0.01)
      .name('foamRoughness')
      .onChange((v: number) => setState('foamRoughness', v));
    foamFolder
      .add(this.params, 'whitecapThreshold', 0.15, 0.95, 0.01)
      .name('whitecapThreshold')
      .onChange((v: number) => setState('whitecapThreshold', v));
    foamFolder
      .add(this.params, 'whitecapIntensity', 0.0, 2.0, 0.02)
      .name('whitecapIntensity')
      .onChange((v: number) => setState('whitecapIntensity', v));
    foamFolder
      .add(this.params, 'shoreFoamWidth', 0.3, 2.0, 0.02)
      .name('shoreFoamWidth')
      .onChange((v: number) => setState('shoreFoamWidth', v));
    foamFolder
      .add(this.params, 'shoreFoamIntensity', 0.0, 2.0, 0.02)
      .name('shoreFoamIntensity')
      .onChange((v: number) => setState('shoreFoamIntensity', v));
    foamFolder
      .add(this.params, 'sprayIntensity', 0.0, 1.5, 0.02)
      .name('sprayIntensity')
      .onChange((v: number) => setState('sprayIntensity', v));

    const waveFolder = this.gui.addFolder('海浪与风力 Ocean');
    waveFolder
      .add(this.params, 'windSpeed', 1, 28, 0.1)
      .name('风速 (m/s)')
      .onChange((v: number) => this.ocean.setWindSpeed(v));
    waveFolder
      .add(this.params, 'windDirectionDeg', -180, 180, 1)
      .name('风向 (°)')
      .onChange((v: number) => setState('windDirection', (v * Math.PI) / 180));
    waveFolder
      .add(this.params, 'waveHeight', 0.2, 2.8, 0.02)
      .name('波高倍率')
      .onChange((v: number) => setState('waveHeight', v));
    waveFolder
      .add(this.params, 'waveSteepness', 0.15, 0.92, 0.01)
      .name('波峰陡峭度')
      .onChange((v: number) => setState('waveSteepness', v));
    waveFolder
      .add(this.params, 'swellStrength', 0.1, 2.2, 0.02)
      .name('涌浪强度')
      .onChange((v: number) => setState('swellStrength', v));
    waveFolder.close();

    const skyFolder = this.gui.addFolder('太阳与天空 Sky');
    skyFolder
      .add(this.params, 'sunElevation', -1, 65, 0.2)
      .name('太阳高度角 (°)')
      .onChange((v: number) => this.ocean.setSunElevation(v));
    skyFolder
      .add(this.params, 'sunAzimuth', -120, 120, 0.5)
      .name('太阳方位角 (°)')
      .onChange((v: number) => this.ocean.setSunAzimuth(v));
    skyFolder
      .add(this.params, 'cloudCoverage', 0, 1, 0.01)
      .name('云量')
      .onChange((v: number) => this.ocean.setCloudCoverage(v));
    skyFolder
      .add(this.params, 'cloudDensity', 0, 1.5, 0.02)
      .name('云层厚度')
      .onChange((v: number) => setState('cloudDensity', v));
    skyFolder
      .add(this.params, 'fogDensity', 0, 1.4, 0.02)
      .name('雾气浓度')
      .onChange((v: number) => this.ocean.setFogDensity(v));
    skyFolder
      .add(this.params, 'exposure', 0.5, 1.6, 0.01)
      .name('曝光度')
      .onChange((v: number) => this.ocean.setExposure(v));
    skyFolder
      .add(this.params, 'colorTemperature', 3400, 8400, 50)
      .name('色温 (K)')
      .onChange((v: number) => setState('colorTemperature', v));
    skyFolder.close();

    const weatherFolder = this.gui.addFolder('天气与特效 Weather');
    weatherFolder
      .add(this.params, 'rainIntensity', 0, 1, 0.01)
      .name('降雨强度')
      .onChange((v: number) => this.ocean.setRainIntensity(v));
    weatherFolder
      .add(this.params, 'transitionDuration', 2, 24, 1)
      .name('过渡时长 (s)')
      .onChange((v: number) => {
        this.transitionDuration = v;
      });
    weatherFolder
      .add(this.params, 'lightningEnabled')
      .name('暴风雨闪电')
      .onChange((v: boolean) => this.ocean.setLightningEnabled(v));
    weatherFolder.add(this.params, 'triggerLightning').name('触发一次闪电');
    weatherFolder
      .add(this.params, 'lensDropsEnabled')
      .name('镜头雨滴 (默认关)')
      .onChange((v: boolean) => this.ocean.setLensDropsEnabled(v));
    weatherFolder.close();

    const perfFolder = this.gui.addFolder('画质与性能 Quality');
    perfFolder
      .add(this.params, 'quality', ['auto', 'high', 'medium', 'low'])
      .name('渲染画质')
      .onChange((v: QualitySetting) => this.ocean.setQuality(v));
    perfFolder.close();

    this.syncIntervalId = window.setInterval(() => {
      if (!this.visible) return;
      if (this.ocean.experience.weather.isTransitioning) {
        this.syncFromState();
        this.gui.controllersRecursive().forEach((c) => c.updateDisplay());
      }
    }, 200);
  }

  public syncFromState(): void {
    const s = this.ocean.state;
    this.params.debugView = s.debugView;
    this.params.windSpeed = Number(s.windSpeed.toFixed(1));
    this.params.windDirectionDeg = Math.round((s.windDirection * 180) / Math.PI);
    this.params.waveHeight = Number(s.waveHeight.toFixed(2));
    this.params.waveSteepness = Number(s.waveSteepness.toFixed(2));
    this.params.swellStrength = Number(s.swellStrength.toFixed(2));

    this.params.foamCoverage = Number(s.foamCoverage.toFixed(2));
    this.params.foamDensity = Number(s.foamDensity.toFixed(2));
    this.params.foamBrightness = Number(s.foamBrightness.toFixed(2));
    this.params.foamOpacity = Number(s.foamOpacity.toFixed(2));
    this.params.foamMacroScale = Number(s.foamMacroScale.toFixed(2));
    this.params.foamMesoScale = Number(s.foamMesoScale.toFixed(2));
    this.params.foamMicroScale = Number(s.foamMicroScale.toFixed(2));
    this.params.foamBubbleSize = Number(s.foamBubbleSize.toFixed(2));
    this.params.foamPorosity = Number(s.foamPorosity.toFixed(2));
    this.params.foamEdgeSharpness = Number(s.foamEdgeSharpness.toFixed(2));
    this.params.foamDistortion = Number(s.foamDistortion.toFixed(2));
    this.params.foamLifetime = Number(s.foamLifetime.toFixed(2));
    this.params.foamDecay = Number(s.foamDecay.toFixed(2));
    this.params.foamAdvection = Number(s.foamAdvection.toFixed(2));
    this.params.foamFragmentation = Number(s.foamFragmentation.toFixed(2));
    this.params.foamNormalStrength = Number(s.foamNormalStrength.toFixed(2));
    this.params.foamRoughness = Number(s.foamRoughness.toFixed(2));
    this.params.whitecapThreshold = Number(s.whitecapThreshold.toFixed(2));
    this.params.whitecapIntensity = Number(s.whitecapIntensity.toFixed(2));
    this.params.shoreFoamWidth = Number(s.shoreFoamWidth.toFixed(2));
    this.params.shoreFoamIntensity = Number(s.shoreFoamIntensity.toFixed(2));
    this.params.sprayIntensity = Number(s.sprayIntensity.toFixed(2));

    this.params.sunElevation = Number(s.sunElevation.toFixed(1));
    this.params.sunAzimuth = Number(s.sunAzimuth.toFixed(1));
    this.params.cloudCoverage = Number(s.cloudCoverage.toFixed(2));
    this.params.cloudDensity = Number(s.cloudDensity.toFixed(2));
    this.params.rainIntensity = Number(s.rainIntensity.toFixed(2));
    this.params.fogDensity = Number(s.fogDensity.toFixed(2));
    this.params.exposure = Number(s.exposure.toFixed(2));
    this.params.colorTemperature = Math.round(s.colorTemperature);
    this.params.lightningEnabled = s.lightningEnabled;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.gui.domElement.classList.toggle('sw-gui-hidden', !visible);
    if (visible) {
      this.syncFromState();
      this.gui.controllersRecursive().forEach((c) => c.updateDisplay());
    }
  }

  public toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  public dispose(): void {
    window.clearInterval(this.syncIntervalId);
    this.gui.destroy();
  }
}
