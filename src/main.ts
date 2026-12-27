import posterUrl from '../poster-lite.webp';
import { isMobileDevice } from './core/MobileBudget';
import { timeFromUrl } from './ui/SolarControls';
import './style.css';
import { OceanBackground } from './OceanBackground';
import {
  OceanDebugView,
  QualitySetting,
  WeatherPresetName,
} from './environment/EnvironmentState';
import { WEATHER_PRESET_ORDER } from './environment/WeatherPresets';
import {
  COAST_CAMERA_PRESETS,
  CoastCameraPresetId,
} from './ocean/CoastLayout';
import { WeatherControls } from './ui/WeatherControls';
import type { DebugPanel } from './ui/DebugPanel';
import { PerformanceHud } from './ui/PerformanceHud';

interface SeawaveCaptureHarness {
  setCamera: (preset: CoastCameraPresetId | null) => void;
  setCustomCamera: (
    pos: [number, number, number],
    target: [number, number, number],
    fov?: number
  ) => void;
  getCameraMetadata: () => ReturnType<
    OceanBackground['experience']['camera']['getMatrixMetadata']
  >;
  setWeather: (weather: WeatherPresetName, duration?: number) => void;
  setQuality: (quality: QualitySetting) => void;
  setDebugView: (view: OceanDebugView) => void;
  reset: (seed?: number) => void;
  stepFrames: (count: number, dt?: number, renderLastOnly?: boolean) => void;
  getTelemetry: () => {
    time: number;
    simulationStepId: number;
    renderFrameId: number;
    splash: ReturnType<OceanBackground['experience']['rockSplash']['telemetry'] extends never ? never : () => OceanBackground['experience']['rockSplash']['telemetry']>;
    perf: ReturnType<OceanBackground['getPerformanceSnapshot']>;
    canvasWidth: number;
    canvasHeight: number;
    viewportWidth: number;
    viewportHeight: number;
    dpr: number;
  };
  getSegmentEventLog: (options?: {
    segmentId?: number;
    rockId?: string;
    maxSteps?: number;
  }) => ReturnType<
    OceanBackground['experience']['rockSplash']['getSegmentEventLog']
  >;
  getCoastalChecksums: () => {
    surface: string;
    rise: string;
    flowImpact: string;
    rockFoam: string;
    wetMemory: string;
  };
  measureFolding: () => ReturnType<
    OceanBackground['experience']['ocean']['measureActualTriangleFolding']
  >;
}

declare global {
  interface Window {
    __SEAWAVE__?: OceanBackground;
    __SEAWAVE_CAPTURE__?: SeawaveCaptureHarness;
  }
}

function parseQueryParams(): {
  weather: WeatherPresetName;
  quality: QualitySetting;
  hideUi: boolean;
  showFps: boolean;
  showDebug: boolean;
  captureMode: boolean;
  seed: number;
  camera: CoastCameraPresetId | null;
  debugView: OceanDebugView | null;
} {
  const params = new URLSearchParams(window.location.search);
  const rawWeather = params.get('weather') as WeatherPresetName | null;
  const weather: WeatherPresetName =
    rawWeather && WEATHER_PRESET_ORDER.includes(rawWeather)
      ? rawWeather
      : 'sunny';

  const rawQuality = params.get('quality') as QualitySetting | null;
  const validQualities: QualitySetting[] = ['auto', 'high', 'medium', 'low'];
  const quality: QualitySetting =
    rawQuality && validQualities.includes(rawQuality) ? rawQuality : 'auto';

  const captureMode = params.get('capture') === '1';
  const rawSeed = Number(params.get('seed'));
  const seed = Number.isFinite(rawSeed) && rawSeed > 0 ? Math.floor(rawSeed) : 4201;

  const rawCam = params.get('camera') as CoastCameraPresetId | null;
  const camera =
    rawCam && Object.prototype.hasOwnProperty.call(COAST_CAMERA_PRESETS, rawCam)
      ? rawCam
      : 'C10';

  const rawDbg = params.get('debugView');
  const parsedDbg = rawDbg !== null ? Number(rawDbg) : NaN;
  const debugView =
    Number.isInteger(parsedDbg) && parsedDbg >= 0 && parsedDbg <= 50
      ? (parsedDbg as OceanDebugView)
      : null;

  return {
    weather,
    quality,
    hideUi: params.get('ui') === '0' || captureMode,
    showFps: !captureMode && params.get('fps') === '1',
    showDebug: !captureMode && params.get('debug') === '1',
    captureMode,
    seed,
    camera,
    debugView,
  };
}

function renderWebglFallback(reason: string): void {
  const host = uiRoot ?? document.body;
  const isOffline = window.location.protocol === 'file:';
  const lowUrl = new URL(window.location.href);
  lowUrl.searchParams.set('quality', 'low');
  lowUrl.searchParams.delete('capture');

  const panel = document.createElement('div');
  panel.className = 'sw-webgl-fallback';
  panel.setAttribute('role', 'alert');

  const card = document.createElement('div');
  card.className = 'sw-webgl-fallback-card';

  const heading = document.createElement('h2');
  heading.textContent = 'WebGL2 渲染初始化失败';

  const desc = document.createElement('p');
  desc.textContent = reason;

  const actions = document.createElement('div');
  actions.className = 'sw-webgl-fallback-actions';

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'sw-icon-btn is-active';
  retryBtn.textContent = '重试';
  retryBtn.addEventListener('click', () => window.location.reload());

  const lowLink = document.createElement('a');
  lowLink.className = 'sw-icon-btn';
  lowLink.href = lowUrl.toString();
  lowLink.textContent = '低画质重试';

  actions.append(retryBtn, lowLink);

  if (!isOffline) {
    const dirLink = document.createElement('a');
    dirLink.className = 'sw-icon-btn';
    dirLink.href = '/preview.html';
    dirLink.textContent = '场景目录';
    actions.append(dirLink);
  }

  card.append(heading, desc, actions);
  panel.append(card);
  host.append(panel);
}

function checkWebgl2Available(): string | null {
  if (typeof window.WebGL2RenderingContext === 'undefined') {
    return '当前浏览器未启用 WebGL2，请升级浏览器或开启硬件加速。';
  }
  // The real context creation below already reports unsupported hardware.
  return null;
}

const config = parseQueryParams();
const backgroundContainer = document.querySelector<HTMLElement>('#background');
const uiRoot = document.querySelector<HTMLElement>('#ui-root');

function startScene(){
const webglErr = checkWebgl2Available();
let ocean: OceanBackground | null = null;

if (webglErr) {
  renderWebglFallback(webglErr);
} else {
  try {
    ocean = new OceanBackground({
      container: backgroundContainer,
      weather: config.weather,
      quality: config.quality,
      interactive: !config.captureMode,
      captureMode: config.captureMode,
      seed: config.seed,
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : '未知 WebGL2 渲染初始化错误';
    renderWebglFallback(`实时海洋渲染初始化失败：${msg}`);
  }
}

if (ocean) {
  ocean.setSceneFrame(timeFromUrl(new URLSearchParams(location.search)));
  window.__SEAWAVE__ = ocean;
  if (!config.captureMode && !config.hideUi && uiRoot) {
    const loading = document.createElement('div');
    loading.className = 'sw-loading';
    loading.setAttribute('role', 'status');
    loading.textContent = '正在准备海面与云层…';
    uiRoot.append(loading);
    const scene = ocean.experience;
    requestAnimationFrame(function checkReady() {
      if (scene.renderFrameId || !scene.renderer.canvas.isConnected) loading.remove();
      else requestAnimationFrame(checkReady);
    });
  }

  if (config.camera) {
    ocean.experience.camera.setFixedPreset(config.camera);
  }
  if (config.debugView !== null) {
    ocean.setDebugView(config.debugView);
  }

// Explicit deterministic capture harness (NEVER activated on normal user visits — Section 02 & 12.2)
if (config.captureMode) {
  if (uiRoot) {
    uiRoot.style.display = 'none';
  }
  ocean.experience.setCaptureMode(true, config.seed);
  window.__SEAWAVE_CAPTURE__ = {
    setCamera: (preset) => ocean.experience.camera.setFixedPreset(preset),
    setCustomCamera: (pos, target, fov) =>
      ocean.experience.camera.setCustomPose(pos, target, fov),
    getCameraMetadata: () => ocean.experience.camera.getMatrixMetadata(),
    setWeather: (weather, duration = 0) =>
      ocean.setWeather(weather, { duration }),
    setQuality: (quality) => ocean.setQuality(quality),
    setDebugView: (view) => ocean.setDebugView(view),
    reset: (seed = config.seed) => {
      ocean.experience.time.elapsed = 0;
      ocean.experience.weather.cloudMotion.set(0, 0, 0);
      ocean.experience.clearAllCoastalHistory();
      ocean.experience.rockSplash.reset(seed);
    },
    stepFrames: (count, dt = 1 / 60, renderLastOnly = true) => {
      for (let i = 0; i < count; i++) {
        const shouldRender = !renderLastOnly || i === count - 1;
        ocean.experience.stepManualFrame(dt, shouldRender);
      }
    },
    getTelemetry: () => {
      const canvas = ocean.experience.renderer.instance.domElement;
      return {
        time: Number(ocean.experience.time.elapsed.toFixed(4)),
        simulationStepId: ocean.experience.simulationStepId,
        renderFrameId: ocean.experience.renderFrameId,
        splash: ocean.experience.rockSplash.telemetry,
        perf: ocean.getPerformanceSnapshot(),
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
      };
    },
    getSegmentEventLog: (options) =>
      ocean.experience.rockSplash.getSegmentEventLog(options),
    getCoastalChecksums: () => {
      const r = ocean.experience.renderer.instance;
      const ci = ocean.experience.coastalInteraction;
      return {
        surface: ci.computeTextureChecksumForTest(r, 'surface'),
        rise: ci.computeTextureChecksumForTest(r, 'rise'),
        flowImpact: ci.computeTextureChecksumForTest(r, 'flowImpact'),
        rockFoam: ci.computeTextureChecksumForTest(r, 'rockFoam'),
        wetMemory: ci.computeTextureChecksumForTest(r, 'wetMemory'),
      };
    },
    measureFolding: () =>
      ocean.experience.ocean.measureActualTriangleFolding(
        ocean.experience.renderer.instance,
        ocean.state,
        ocean.experience.camera.instance.position,
        ocean.experience.time.elapsed
      ),
  };
} else if (uiRoot) {
  let debugPanel: DebugPanel | undefined;
  let opening=false;
  const toggleDebug=()=>{
    if(debugPanel)return debugPanel.toggle();
    if(opening)return true;
    opening=true;
    import('./ui/DebugPanel').then(({DebugPanel})=>{
      debugPanel=new DebugPanel(ocean!);
      debugPanel.setVisible(true);
    }).catch(err=>{opening=false;controls.setDebugActive(false);console.error(err);});
    return true;
  };
  const perfHud = new PerformanceHud(uiRoot, ocean);
  const controls = new WeatherControls({
    root: uiRoot,
    ocean,
    onToggleDebug: toggleDebug,
    onTogglePerfHud: () => perfHud.toggle(),
    onStartBenchmark: () => {
      controls.setFpsActive(true);
      perfHud.startBenchmark();
    },
    getTransitionDuration: () => debugPanel?.transitionDuration ?? 12,
  });

  if (config.hideUi) {
    controls.setUiHidden(true);
  }
  if (config.showFps) {
    perfHud.setVisible(true);
    controls.setFpsActive(true);
  }
  if (config.showDebug) {
    toggleDebug();
    controls.setDebugActive(true);
  }

  window.addEventListener('keydown', (e) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    const key = e.key.toLowerCase();
    if (key === 'h') {
      controls.toggleUiHidden();
    } else if (key === 'd') {
      const open = toggleDebug();
      controls.setDebugActive(open);
    } else if (key === 'f') {
      const open = perfHud.toggle();
      controls.setFpsActive(open);
    } else if (key === 'b') {
      if (ocean.experience.benchmark.isRunning) {
        perfHud.cancelBenchmark();
      } else {
        controls.setFpsActive(true);
        perfHud.startBenchmark();
      }
    } else if (key === 'escape') {
      perfHud.cancelBenchmark();
    } else if (key >= '1' && key <= '6') {
      if (ocean.experience.benchmark.isRunning) return;
      const idx = Number(key) - 1;
      const preset = WEATHER_PRESET_ORDER[idx];
      if (preset) {
        ocean.setWeather(preset, { duration: debugPanel?.transitionDuration ?? 12 });
      }
    }
  });
}
}

}
const portrait=matchMedia('(orientation:portrait)').matches;
const initial=new URLSearchParams(location.search);
if(isMobileDevice() && portrait && config.weather==='sunny' && config.camera==='C10' &&
   !config.captureMode && !initial.has('hour') && !config.debugView) {
  const poster=document.createElement('img');
  poster.alt='';
  poster.style.cssText='position:fixed;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;z-index:1;transition:opacity .32s';
  poster.src=posterUrl;
  poster.fetchPriority='high';
  document.body.appendChild(poster);
  const hide=()=>{
    const app=window.__SEAWAVE__;
    if(!app || app.experience.renderFrameId || !app.experience.renderer.canvas.isConnected){
      poster.style.opacity='0';setTimeout(()=>poster.remove(),350);
    }else requestAnimationFrame(hide);
  };
  requestAnimationFrame(()=>requestAnimationFrame(()=>{startScene();requestAnimationFrame(hide);}));
}else startScene();

export { OceanBackground };
