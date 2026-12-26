import GUI from 'lil-gui';
import { OceanBackground } from '../OceanBackground';
import {
  EnvironmentState,
  OceanDebugView,
  QualitySetting,
} from '../environment/EnvironmentState';

const DEBUG_VIEW_OPTIONS: Record<string, OceanDebugView> = {
  '01. Final Rendering (最终画面)': 0,
  '02. Wave Height Field (波高场)': 1,
  '03. Macro Wave Normal (宏观法线)': 2,
  '04. Micro Normal (微观法线)': 3,
  '05. Normal Layer A (表面波纹 L3)': 4,
  '06. Normal Layer B (风致微波 L4)': 5,
  '07. Normal Layer C (毛细波 L5)': 6,
  '08. Surface Roughness (表面粗糙度)': 7,
  '09. Specular Reflection Only (仅镜面高光)': 8,
  '10. Sky Reflection Only (仅天空反射)': 9,
  '11. Water Refraction Only (仅水体折射)': 10,
  '12. Seabed Only (仅海床)': 11,
  '13. Foam Mask (泡沫遮罩)': 12,
  '14. Fresnel Factor (菲涅耳因子)': 13,
  '15. UV / World Coordinate (世界网格)': 14,
  '16. Foam Density (泡沫密度)': 15,
  '17. Foam Thickness (泡沫厚度)': 16,
  '18. Subsurface Bubble Concentration (水下气泡浓度)': 17,
  '19. Foam History RT (Ping-Pong 历史场)': 18,
  '20. Wave Jacobian Determinant (雅可比折叠场)': 19,
  '21. Spatial Wind Variation (局部风场)': 20,
  '22. Wireframe (网格线框)': 21,
  '23. Displaced Position (变形世界坐标)': 22,
  '24. Surface Slope (浪壁坡度)': 23,
  '25. Triangle Stretch Ratio (三角形拉伸比)': 24,
  '26. Foam UV (泡沫UV投影)': 25,
  '27. Normal Direction (最终世界法线)': 26,
  '28. LOD Level Debug (径向LOD分级)': 27,
  '29. Distance Fade (距离衰减曲线)': 28,
  '30. Normal Variance (法线方差)': 29,
  '31. Foam Simulation Bounds (160m模拟边界)': 30,
  '32. Fog Factor (雾效混合因子)': 31,
  '33. Foam Generation (实时破碎生成)': 32,
  '34. Foam Age / Freshness (泡沫年龄阶段)': 33,
  '35. Foam Micro Detail (微观气泡与孔洞)': 34,
  '36. Final Foam Lighting (最终泡沫光照)': 35,
};

/**
 * Toggleable lil-gui V4.1 debug panel featuring:
 * - 21 Shader Diagnostic Views + 10 Layer Feature Toggles + Fixed-Time Step Mode
 * - Dedicated Ocean Surface (12 params), Wave Dynamics (12 params), and Foam Material (19 params) groups
 * - Sky/Rain/Quality controls
 */
export class DebugPanel {
  public readonly gui: GUI;
  public transitionDuration = 12;

  private visible = false;
  private readonly ocean: OceanBackground;
  private readonly syncIntervalId: number;

  private readonly params = {
    debugView: 0 as OceanDebugView,

    // 10 Diagnostic Switches
    enableMacroWave: true,
    enableMicroWave: true,
    enableNormalLayerA: true,
    enableNormalLayerB: true,
    enableNormalLayerC: true,
    enableSpecular: true,
    enableReflection: true,
    enableRefraction: true,
    enableCaustics: true,
    enableFoam: true,

    // Fixed-Time Inspection Controls
    paused: false,
    stepOneFrame: () => {},
    stepHalfSecond: () => {},

    // Group 1: Ocean Surface (12 params)
    microNormalStrength: 1.0,
    microNormalScale: 1.0,
    normalDirectionSpread: 0.58,
    normalAnisotropy: 1.26,
    normalWarpStrength: 0.58,
    normalWarpScale: 1.0,
    stochasticSampling: 1.0,
    localWindStrength: 0.68,
    localWindScale: 1.0,
    normalVariance: 1.0,
    surfaceRoughness: 0.032,
    specularFiltering: 1.0,

    // Group 1B: Micro Detail (V4.1.1)
    microDetailStrength: 1.15,
    microDetailScale: 1.0,
    microDetailFiltering: 0.85,
    normalVarianceStrength: 1.0,
    domainWarpStrength: 0.36,
    surfaceDetailSharpness: 1.15,

    // Group 2: Wave Dynamics (12 params)
    swellAmplitude: 1.05,
    swellDirection: 0.26,
    windWaveAmplitude: 0.96,
    waveSteepness: 0.46,
    waveDirectionSpread: 0.64,
    waveGroupStrength: 0.56,
    waveGroupScale: 1.0,
    crestSharpness: 0.62,
    waveAsymmetry: 0.52,
    waveShadowStrength: 0.65,
    crestTransmission: 1.05,
    waveBreakingThreshold: 0.72,

    // Group 3: Foam Material (19 params)
    foamDensity: 1.0,
    foamThickness: 0.96,
    foamExtinction: 2.55,
    foamCoverage: 0.34,
    foamPorosity: 0.64,
    foamBubbleScale: 1.0,
    foamNormalStrength: 0.82,
    foamRoughness: 0.80,
    freshFoamDuration: 0.8,
    matureFoamDuration: 2.6,
    foamLifetime: 1.0,
    foamDecay: 1.0,
    foamAdvectionSpeed: 1.0,
    foamFragmentation: 0.72,
    bubbleConcentration: 0.95,
    bubbleScattering: 1.15,
    bubbleLifetime: 1.0,
    bubbleDiffusion: 1.0,
    bubbleDepth: 0.75,

    // General Atmosphere & Weather
    windSpeed: 5.2,
    windDirectionDeg: 28,
    waveHeight: 0.82,
    sunElevation: 19.5,
    sunAzimuth: -10,
    cloudCoverage: 0.28,
    rainIntensity: 0,
    fogDensity: 0.14,
    exposure: 1.03,
    transitionDuration: 12,
    quality: 'auto' as QualitySetting,
    lightningEnabled: true,
    lensDropsEnabled: false,
    triggerLightning: () => {},
  };

  constructor(ocean: OceanBackground) {
    this.ocean = ocean;
    this.gui = new GUI({ title: 'Seawave V4.1.1 海洋渲染调试', width: 320 });
    this.gui.domElement.classList.add('sw-gui-hidden');

    this.syncFromState();
    this.params.quality = ocean.experience.quality.setting;
    this.params.triggerLightning = () => this.ocean.triggerLightning();

    const stepManual = (dt: number) => {
      const exp = this.ocean.experience;
      this.ocean.pause();
      this.params.paused = true;
      const nextT = exp.time.elapsed + dt;
      exp.time.elapsed = nextT;
      const s = exp.weather.state;
      const camPos = exp.camera.instance.position;
      exp.sky.update(s, camPos);
      exp.clouds.update(s, camPos, nextT);
      exp.atmosphere.update(s, nextT);
      exp.ocean.update(exp.renderer.instance, s, camPos, nextT, dt);
      exp.shoreline.update(s, camPos, nextT, exp.renderer.instance, exp.ocean.foam.historyTexture, exp.ocean.foam.detailTexture);
      exp.rain.update(s, camPos, nextT);
      exp.seaSpray.update(s, camPos, nextT);
      exp.postProcessing.update(nextT, s.rainIntensity, exp.rainRipples.lensDropsEnabled, s.sunIntensity);
      exp.postProcessing.render();
    };
    this.params.stepOneFrame = () => stepManual(1 / 60);
    this.params.stepHalfSecond = () => stepManual(0.5);

    const setState = <K extends keyof EnvironmentState>(
      key: K,
      value: EnvironmentState[K]
    ) => {
      this.ocean.experience.weather.setOverride(key, value);
    };

    // 1. Diagnostic Debug Mode + 10 Switches + Fixed-Time Mode
    const diagFolder = this.gui.addFolder('诊断视图 & 开关 Debug Mode');
    diagFolder
      .add(this.params, 'debugView', DEBUG_VIEW_OPTIONS)
      .name('Shader Output')
      .onChange((v: OceanDebugView) => this.ocean.setDebugView(Number(v) as OceanDebugView));
    diagFolder
      .add(this.params, 'paused')
      .name('固定时间 (Pause)')
      .onChange((p: boolean) => (p ? this.ocean.pause() : this.ocean.resume()));
    diagFolder.add(this.params, 'stepOneFrame').name('逐帧前进 (+1/60s)');
    diagFolder.add(this.params, 'stepHalfSecond').name('步进 (+0.5s)');

    const switchFolder = diagFolder.addFolder('独立渲染层开关 (10)');
    switchFolder.add(this.params, 'enableMacroWave').onChange((v: boolean) => setState('enableMacroWave', v));
    switchFolder.add(this.params, 'enableMicroWave').onChange((v: boolean) => setState('enableMicroWave', v));
    switchFolder.add(this.params, 'enableNormalLayerA').onChange((v: boolean) => setState('enableNormalLayerA', v));
    switchFolder.add(this.params, 'enableNormalLayerB').onChange((v: boolean) => setState('enableNormalLayerB', v));
    switchFolder.add(this.params, 'enableNormalLayerC').onChange((v: boolean) => setState('enableNormalLayerC', v));
    switchFolder.add(this.params, 'enableSpecular').onChange((v: boolean) => setState('enableSpecular', v));
    switchFolder.add(this.params, 'enableReflection').onChange((v: boolean) => setState('enableReflection', v));
    switchFolder.add(this.params, 'enableRefraction').onChange((v: boolean) => setState('enableRefraction', v));
    switchFolder.add(this.params, 'enableCaustics').onChange((v: boolean) => setState('enableCaustics', v));
    switchFolder.add(this.params, 'enableFoam').onChange((v: boolean) => setState('enableFoam', v));
    switchFolder.close();

    // 2. Group 1: Ocean Surface (12 params)
    const surfFolder = this.gui.addFolder('Ocean Surface');
    surfFolder.add(this.params, 'microNormalStrength', 0, 2.0, 0.02).onChange((v: number) => setState('microNormalStrength', v));
    surfFolder.add(this.params, 'microNormalScale', 0.4, 2.5, 0.02).onChange((v: number) => setState('microNormalScale', v));
    surfFolder.add(this.params, 'normalDirectionSpread', 0.05, 1.4, 0.02).onChange((v: number) => setState('normalDirectionSpread', v));
    surfFolder.add(this.params, 'normalAnisotropy', 0.75, 2.4, 0.02).onChange((v: number) => setState('normalAnisotropy', v));
    surfFolder.add(this.params, 'normalWarpStrength', 0, 1.5, 0.02).onChange((v: number) => setState('normalWarpStrength', v));
    surfFolder.add(this.params, 'normalWarpScale', 0.4, 2.5, 0.02).onChange((v: number) => setState('normalWarpScale', v));
    surfFolder.add(this.params, 'stochasticSampling', 0, 1.0, 0.05).onChange((v: number) => setState('stochasticSampling', v));
    surfFolder.add(this.params, 'localWindStrength', 0, 1.2, 0.02).onChange((v: number) => setState('localWindStrength', v));
    surfFolder.add(this.params, 'localWindScale', 0.4, 2.5, 0.02).onChange((v: number) => setState('localWindScale', v));
    surfFolder.add(this.params, 'normalVariance', 0, 2.0, 0.02).onChange((v: number) => setState('normalVariance', v));
    surfFolder.add(this.params, 'surfaceRoughness', 0.01, 0.45, 0.005).onChange((v: number) => setState('surfaceRoughness', v));
    surfFolder.add(this.params, 'specularFiltering', 0, 2.0, 0.02).onChange((v: number) => setState('specularFiltering', v));

    // 2B. Group 1B: Micro Detail (V4.1.1 physical normal/roughness controls)
    const microFolder = this.gui.addFolder('Micro Detail (V4.1.1)');
    microFolder.add(this.params, 'microDetailStrength', 0, 2.5, 0.02).onChange((v: number) => setState('microDetailStrength', v));
    microFolder.add(this.params, 'microDetailScale', 0.4, 2.5, 0.02).onChange((v: number) => setState('microDetailScale', v));
    microFolder.add(this.params, 'microDetailFiltering', 0.2, 2.5, 0.02).onChange((v: number) => setState('microDetailFiltering', v));
    microFolder.add(this.params, 'normalVarianceStrength', 0, 2.5, 0.02).onChange((v: number) => setState('normalVarianceStrength', v));
    microFolder.add(this.params, 'domainWarpStrength', 0, 1.5, 0.02).onChange((v: number) => setState('domainWarpStrength', v));
    microFolder.add(this.params, 'surfaceDetailSharpness', 0.2, 2.0, 0.02).onChange((v: number) => setState('surfaceDetailSharpness', v));

    // 3. Group 2: Wave Dynamics (12 params)
    const dynFolder = this.gui.addFolder('Wave Dynamics');
    dynFolder.add(this.params, 'swellAmplitude', 0, 2.5, 0.02).onChange((v: number) => setState('swellAmplitude', v));
    dynFolder.add(this.params, 'swellDirection', -3.14, 3.14, 0.02).onChange((v: number) => setState('swellDirection', v));
    dynFolder.add(this.params, 'windWaveAmplitude', 0, 2.5, 0.02).onChange((v: number) => setState('windWaveAmplitude', v));
    dynFolder.add(this.params, 'waveSteepness', 0.15, 0.95, 0.01).onChange((v: number) => setState('waveSteepness', v));
    dynFolder.add(this.params, 'waveDirectionSpread', 0.15, 1.6, 0.02).onChange((v: number) => setState('waveDirectionSpread', v));
    dynFolder.add(this.params, 'waveGroupStrength', 0, 1.0, 0.02).onChange((v: number) => setState('waveGroupStrength', v));
    dynFolder.add(this.params, 'waveGroupScale', 0.4, 2.5, 0.02).onChange((v: number) => setState('waveGroupScale', v));
    dynFolder.add(this.params, 'crestSharpness', 0, 1.2, 0.02).onChange((v: number) => setState('crestSharpness', v));
    dynFolder.add(this.params, 'waveAsymmetry', 0, 1.2, 0.02).onChange((v: number) => setState('waveAsymmetry', v));
    dynFolder.add(this.params, 'waveShadowStrength', 0, 1.2, 0.02).onChange((v: number) => setState('waveShadowStrength', v));
    dynFolder.add(this.params, 'crestTransmission', 0, 2.0, 0.02).onChange((v: number) => setState('crestTransmission', v));
    dynFolder.add(this.params, 'waveBreakingThreshold', 0.15, 0.95, 0.01).onChange((v: number) => setState('whitecapThreshold', v));
    dynFolder.close();

    // 4. Group 3: Foam Material (19 params)
    const foamFolder = this.gui.addFolder('Foam Material');
    foamFolder.add(this.params, 'foamDensity', 0.2, 2.0, 0.02).onChange((v: number) => setState('foamDensity', v));
    foamFolder.add(this.params, 'foamThickness', 0.2, 2.5, 0.02).onChange((v: number) => setState('foamThickness', v));
    foamFolder.add(this.params, 'foamExtinction', 0.5, 6.0, 0.05).onChange((v: number) => setState('foamExtinction', v));
    foamFolder.add(this.params, 'foamCoverage', 0, 1.5, 0.02).onChange((v: number) => this.ocean.setFoamCoverage(v));
    foamFolder.add(this.params, 'foamPorosity', 0, 1.0, 0.02).onChange((v: number) => setState('foamPorosity', v));
    foamFolder.add(this.params, 'foamBubbleScale', 0.4, 2.0, 0.02).onChange((v: number) => setState('foamBubbleSize', v));
    foamFolder.add(this.params, 'foamNormalStrength', 0, 1.5, 0.02).onChange((v: number) => setState('foamNormalStrength', v));
    foamFolder.add(this.params, 'foamRoughness', 0.3, 0.98, 0.01).onChange((v: number) => setState('foamRoughness', v));
    foamFolder.add(this.params, 'freshFoamDuration', 0.2, 2.0, 0.05).onChange((v: number) => setState('freshFoamDuration', v));
    foamFolder.add(this.params, 'matureFoamDuration', 0.8, 6.0, 0.1).onChange((v: number) => setState('matureFoamDuration', v));
    foamFolder.add(this.params, 'foamLifetime', 0.3, 2.5, 0.05).onChange((v: number) => setState('foamLifetime', v));
    foamFolder.add(this.params, 'foamDecay', 0.3, 2.5, 0.05).onChange((v: number) => setState('foamDecay', v));
    foamFolder.add(this.params, 'foamAdvectionSpeed', 0, 2.5, 0.05).onChange((v: number) => setState('foamAdvection', v));
    foamFolder.add(this.params, 'foamFragmentation', 0, 1.2, 0.02).onChange((v: number) => setState('foamFragmentation', v));
    foamFolder.add(this.params, 'bubbleConcentration', 0, 2.0, 0.02).onChange((v: number) => setState('bubbleConcentration', v));
    foamFolder.add(this.params, 'bubbleScattering', 0, 2.5, 0.02).onChange((v: number) => setState('bubbleScattering', v));
    foamFolder.add(this.params, 'bubbleLifetime', 0.3, 2.5, 0.05).onChange((v: number) => setState('bubbleLifetime', v));
    foamFolder.add(this.params, 'bubbleDiffusion', 0.2, 2.5, 0.05).onChange((v: number) => setState('bubbleDiffusion', v));
    foamFolder.add(this.params, 'bubbleDepth', 0.2, 2.5, 0.05).onChange((v: number) => setState('bubbleDepth', v));
    foamFolder.close();

    // 5. Environment & Quality
    const envFolder = this.gui.addFolder('环境与画质 System');
    envFolder.add(this.params, 'windSpeed', 1, 28, 0.1).name('风速 (m/s)').onChange((v: number) => this.ocean.setWindSpeed(v));
    envFolder.add(this.params, 'windDirectionDeg', -180, 180, 1).name('风向 (°)').onChange((v: number) => setState('windDirection', (v * Math.PI) / 180));
    envFolder.add(this.params, 'waveHeight', 0.2, 2.8, 0.02).name('波高倍率').onChange((v: number) => setState('waveHeight', v));
    envFolder.add(this.params, 'sunElevation', -1, 65, 0.2).name('太阳高度 (°)').onChange((v: number) => this.ocean.setSunElevation(v));
    envFolder.add(this.params, 'sunAzimuth', -120, 120, 0.5).name('太阳方位 (°)').onChange((v: number) => this.ocean.setSunAzimuth(v));
    envFolder.add(this.params, 'cloudCoverage', 0, 1, 0.01).name('云量').onChange((v: number) => this.ocean.setCloudCoverage(v));
    envFolder.add(this.params, 'rainIntensity', 0, 1, 0.01).name('降雨强度').onChange((v: number) => this.ocean.setRainIntensity(v));
    envFolder.add(this.params, 'fogDensity', 0, 1.4, 0.02).name('雾气浓度').onChange((v: number) => this.ocean.setFogDensity(v));
    envFolder.add(this.params, 'exposure', 0.5, 1.6, 0.01).name('曝光度').onChange((v: number) => this.ocean.setExposure(v));
    envFolder.add(this.params, 'transitionDuration', 2, 24, 1).name('过渡时长 (s)').onChange((v: number) => { this.transitionDuration = v; });
    envFolder.add(this.params, 'quality', ['auto', 'high', 'medium', 'low']).name('画质分级').onChange((v: QualitySetting) => this.ocean.setQuality(v));
    envFolder.add(this.params, 'lightningEnabled').name('启用闪电').onChange((v: boolean) => this.ocean.setLightningEnabled(v));
    envFolder.add(this.params, 'triggerLightning').name('⚡ 触发闪电');
    envFolder.close();

    this.syncIntervalId = window.setInterval(() => {
      if (this.visible) {
        this.syncFromState();
      }
    }, 320);
  }

  private syncFromState(): void {
    const s = this.ocean.experience.weather.state;
    this.params.debugView = s.debugView;
    this.params.enableMacroWave = s.enableMacroWave;
    this.params.enableMicroWave = s.enableMicroWave;
    this.params.enableNormalLayerA = s.enableNormalLayerA;
    this.params.enableNormalLayerB = s.enableNormalLayerB;
    this.params.enableNormalLayerC = s.enableNormalLayerC;
    this.params.enableSpecular = s.enableSpecular;
    this.params.enableReflection = s.enableReflection;
    this.params.enableRefraction = s.enableRefraction;
    this.params.enableCaustics = s.enableCaustics;
    this.params.enableFoam = s.enableFoam;

    this.params.microNormalStrength = Number(s.microNormalStrength.toFixed(2));
    this.params.microNormalScale = Number(s.microNormalScale.toFixed(2));
    this.params.normalDirectionSpread = Number(s.normalDirectionSpread.toFixed(2));
    this.params.normalAnisotropy = Number(s.normalAnisotropy.toFixed(2));
    this.params.normalWarpStrength = Number(s.normalWarpStrength.toFixed(2));
    this.params.normalWarpScale = Number(s.normalWarpScale.toFixed(2));
    this.params.stochasticSampling = Number(s.stochasticSampling.toFixed(2));
    this.params.localWindStrength = Number(s.localWindStrength.toFixed(2));
    this.params.localWindScale = Number(s.localWindScale.toFixed(2));
    this.params.normalVariance = Number(s.normalVariance.toFixed(2));
    this.params.surfaceRoughness = Number(s.surfaceRoughness.toFixed(3));
    this.params.specularFiltering = Number(s.specularFiltering.toFixed(2));
    this.params.microDetailStrength = Number(s.microDetailStrength.toFixed(2));
    this.params.microDetailScale = Number(s.microDetailScale.toFixed(2));
    this.params.microDetailFiltering = Number(s.microDetailFiltering.toFixed(2));
    this.params.normalVarianceStrength = Number(s.normalVarianceStrength.toFixed(2));
    this.params.domainWarpStrength = Number(s.domainWarpStrength.toFixed(2));
    this.params.surfaceDetailSharpness = Number(s.surfaceDetailSharpness.toFixed(2));

    this.params.swellAmplitude = Number(s.swellAmplitude.toFixed(2));
    this.params.swellDirection = Number(s.swellDirection.toFixed(2));
    this.params.windWaveAmplitude = Number(s.windWaveAmplitude.toFixed(2));
    this.params.waveSteepness = Number(s.waveSteepness.toFixed(2));
    this.params.waveDirectionSpread = Number(s.waveDirectionSpread.toFixed(2));
    this.params.waveGroupStrength = Number(s.waveGroupStrength.toFixed(2));
    this.params.waveGroupScale = Number(s.waveGroupScale.toFixed(2));
    this.params.crestSharpness = Number(s.crestSharpness.toFixed(2));
    this.params.waveAsymmetry = Number(s.waveAsymmetry.toFixed(2));
    this.params.waveShadowStrength = Number(s.waveShadowStrength.toFixed(2));
    this.params.crestTransmission = Number(s.crestTransmission.toFixed(2));
    this.params.waveBreakingThreshold = Number(s.whitecapThreshold.toFixed(2));

    this.params.foamDensity = Number(s.foamDensity.toFixed(2));
    this.params.foamThickness = Number(s.foamThickness.toFixed(2));
    this.params.foamExtinction = Number(s.foamExtinction.toFixed(2));
    this.params.foamCoverage = Number(s.foamCoverage.toFixed(2));
    this.params.foamPorosity = Number(s.foamPorosity.toFixed(2));
    this.params.foamBubbleScale = Number(s.foamBubbleSize.toFixed(2));
    this.params.foamNormalStrength = Number(s.foamNormalStrength.toFixed(2));
    this.params.foamRoughness = Number(s.foamRoughness.toFixed(2));
    this.params.freshFoamDuration = Number(s.freshFoamDuration.toFixed(2));
    this.params.matureFoamDuration = Number(s.matureFoamDuration.toFixed(2));
    this.params.foamLifetime = Number(s.foamLifetime.toFixed(2));
    this.params.foamDecay = Number(s.foamDecay.toFixed(2));
    this.params.foamAdvectionSpeed = Number(s.foamAdvection.toFixed(2));
    this.params.foamFragmentation = Number(s.foamFragmentation.toFixed(2));
    this.params.bubbleConcentration = Number(s.bubbleConcentration.toFixed(2));
    this.params.bubbleScattering = Number(s.bubbleScattering.toFixed(2));
    this.params.bubbleLifetime = Number(s.bubbleLifetime.toFixed(2));
    this.params.bubbleDiffusion = Number(s.bubbleDiffusion.toFixed(2));
    this.params.bubbleDepth = Number(s.bubbleDepth.toFixed(2));

    this.params.windSpeed = Number(s.windSpeed.toFixed(1));
    this.params.windDirectionDeg = Math.round((s.windDirection * 180) / Math.PI);
    this.params.waveHeight = Number(s.waveHeight.toFixed(2));
    this.params.sunElevation = Number(s.sunElevation.toFixed(1));
    this.params.sunAzimuth = Number(s.sunAzimuth.toFixed(1));
    this.params.cloudCoverage = Number(s.cloudCoverage.toFixed(2));
    this.params.rainIntensity = Number(s.rainIntensity.toFixed(2));
    this.params.fogDensity = Number(s.fogDensity.toFixed(2));
    this.params.exposure = Number(s.exposure.toFixed(2));
    this.params.lightningEnabled = s.lightningEnabled;

    for (const controller of this.gui.controllersRecursive()) {
      controller.updateDisplay();
    }
  }

  public setVisible(show: boolean): void {
    this.visible = show;
    if (show) {
      this.syncFromState();
      this.gui.domElement.classList.remove('sw-gui-hidden');
    } else {
      this.gui.domElement.classList.add('sw-gui-hidden');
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
