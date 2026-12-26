import { OceanBackground } from '../OceanBackground';
import { WeatherPresetName } from '../environment/EnvironmentState';
import {
  WEATHER_PRESETS,
  WEATHER_PRESET_ORDER,
} from '../environment/WeatherPresets';

export interface WeatherControlsOptions {
  root: HTMLElement;
  ocean: OceanBackground;
  onToggleDebug: () => boolean;
  onTogglePerfHud: () => boolean;
  onStartBenchmark: () => void;
  getTransitionDuration: () => number;
}

/**
 * Minimalist glassmorphic demo overlay:
 * - Current weather label
 * - 6 weather preset switches
 * - Toggleable Performance HUD (F), Local Benchmark (B), Debug panel (D), Fullscreen, and Pure Background (H) mode
 */
export class WeatherControls {
  private readonly root: HTMLElement;
  private readonly ocean: OceanBackground;
  private readonly weatherButtons = new Map<WeatherPresetName, HTMLButtonElement>();
  private readonly titleEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly dotEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly debugBtn: HTMLButtonElement;
  private readonly fpsBtn: HTMLButtonElement;
  private readonly benchBtn: HTMLButtonElement;
  private readonly unsubPreset: () => void;
  private readonly onTogglePerfHud: () => boolean;

  private fpsIntervalId: number;
  private uiHidden = false;
  private fpsVisible = false;

  constructor(options: WeatherControlsOptions) {
    this.root = options.root;
    this.ocean = options.ocean;
    this.onTogglePerfHud = options.onTogglePerfHud;

    // Top bar: Weather title pill + minimal action buttons
    const topBar = document.createElement('div');
    topBar.className = 'sw-top-bar';

    const statusPill = document.createElement('div');
    statusPill.className = 'sw-status-pill';

    this.dotEl = document.createElement('span');
    this.dotEl.className = 'sw-weather-dot';

    this.titleEl = document.createElement('span');
    this.titleEl.className = 'sw-weather-title';

    this.subtitleEl = document.createElement('span');
    this.subtitleEl.className = 'sw-weather-subtitle';

    statusPill.append(this.dotEl, this.titleEl, this.subtitleEl);

    const actions = document.createElement('div');
    actions.className = 'sw-top-actions';

    this.fpsEl = document.createElement('span');
    this.fpsEl.className = 'sw-fps-badge is-hidden';
    this.fpsEl.textContent = '60 FPS';

    this.fpsBtn = document.createElement('button');
    this.fpsBtn.type = 'button';
    this.fpsBtn.className = 'sw-icon-btn';
    this.fpsBtn.textContent = '性能 (F)';
    this.fpsBtn.addEventListener('click', () => this.toggleFps());

    this.benchBtn = document.createElement('button');
    this.benchBtn.type = 'button';
    this.benchBtn.className = 'sw-icon-btn';
    this.benchBtn.textContent = '跑分 (B)';
    this.benchBtn.addEventListener('click', () => options.onStartBenchmark());

    this.debugBtn = document.createElement('button');
    this.debugBtn.type = 'button';
    this.debugBtn.className = 'sw-icon-btn';
    this.debugBtn.textContent = '调试 (D)';
    this.debugBtn.addEventListener('click', () => {
      const visible = options.onToggleDebug();
      this.debugBtn.classList.toggle('is-active', visible);
    });

    const hideUiBtn = document.createElement('button');
    hideUiBtn.type = 'button';
    hideUiBtn.className = 'sw-icon-btn';
    hideUiBtn.textContent = '纯净背景';
    hideUiBtn.addEventListener('click', () => this.setUiHidden(true));

    const previewLink =
      window.location.protocol !== 'file:'
        ? document.createElement('a')
        : null;
    if (previewLink) {
      previewLink.className = 'sw-icon-btn sw-preview-link';
      previewLink.href = '/preview.html';
      previewLink.textContent = '场景目录';
      previewLink.title = '返回海岸场景预览目录';
    }

    const fsBtn = document.createElement('button');
    fsBtn.type = 'button';
    fsBtn.className = 'sw-icon-btn';
    fsBtn.textContent = '全屏';
    fsBtn.addEventListener('click', () => this.toggleFullscreen());

    if (previewLink) {
      actions.append(
        this.fpsEl,
        previewLink,
        this.fpsBtn,
        this.benchBtn,
        this.debugBtn,
        hideUiBtn,
        fsBtn
      );
    } else {
      actions.append(
        this.fpsEl,
        this.fpsBtn,
        this.benchBtn,
        this.debugBtn,
        hideUiBtn,
        fsBtn
      );
    }
    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'sw-icon-btn';
    const camera = this.ocean.experience.camera;
    const original = camera.captureSnapshot();
    let viewingClouds = original.fixedPreset === 'C6';
    const labelView = () => {
      viewBtn.textContent = viewingClouds ? '回到海面' : '观云';
    };
    labelView();
    viewBtn.addEventListener('click', () => {
      if (this.ocean.experience.benchmark.isRunning) return;
      if (!viewingClouds) camera.setFixedPreset('C6');
      else if (original.fixedPreset === 'C6') camera.setFixedPreset(null);
      else camera.restoreSnapshot(original);
      viewingClouds = !viewingClouds;
      labelView();
    });
    actions.prepend(viewBtn);
    topBar.append(statusPill, actions);

    // Bottom weather selector bar
    const weatherBar = document.createElement('div');
    weatherBar.className = 'sw-weather-bar';

    for (const presetId of WEATHER_PRESET_ORDER) {
      const meta = WEATHER_PRESETS[presetId];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sw-weather-btn';
      btn.dataset.weather = presetId;
      btn.textContent = meta.label;
      btn.addEventListener('click', () => {
        this.ocean.setWeather(presetId, {
          duration: options.getTransitionDuration(),
        });
      });
      this.weatherButtons.set(presetId, btn);
      weatherBar.appendChild(btn);
    }

    // Subtle restore UI pill when in Pure Background mode
    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'sw-icon-btn sw-restore-btn';
    restoreBtn.textContent = '显示控制';
    restoreBtn.addEventListener('click', () => this.setUiHidden(false));

    this.root.append(topBar, weatherBar, restoreBtn);

    this.updateActivePreset(this.ocean.weather);
    this.unsubPreset = this.ocean.experience.weather.onPresetChange((p) => {
      this.updateActivePreset(p);
    });

    this.fpsIntervalId = window.setInterval(() => {
      if (!this.fpsVisible) return;
      const snap = this.ocean.getPerformanceSnapshot();
      const fps = Math.round(snap.fps);
      const tier = this.ocean.experience.quality.currentTier.toUpperCase();
      this.fpsEl.textContent = `${fps} FPS · ${snap.frameTimeMs.toFixed(1)}ms · ${tier}`;
    }, 350);
  }

  public setUiHidden(hidden: boolean): void {
    this.uiHidden = hidden;
    this.root.classList.toggle('sw-ui-hidden', hidden);
  }

  public toggleUiHidden(): void {
    this.setUiHidden(!this.uiHidden);
  }

  public toggleFps(force?: boolean): void {
    const next = force !== undefined ? force : !this.fpsVisible;
    this.fpsVisible = next;
    this.fpsEl.classList.toggle('is-hidden', !this.fpsVisible);
    this.fpsBtn.classList.toggle('is-active', this.fpsVisible);
    // Sync full Performance HUD visibility
    const currentHud = this.onTogglePerfHud();
    if (currentHud !== next) {
      this.onTogglePerfHud();
    }
  }

  public setFpsActive(active: boolean): void {
    this.fpsVisible = active;
    this.fpsEl.classList.toggle('is-hidden', !active);
    this.fpsBtn.classList.toggle('is-active', active);
  }

  public setDebugActive(active: boolean): void {
    this.debugBtn.classList.toggle('is-active', active);
  }

  private toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  private updateActivePreset(preset: WeatherPresetName): void {
    const meta = WEATHER_PRESETS[preset];
    this.titleEl.textContent = meta.label;
    this.subtitleEl.textContent = meta.englishLabel;
    this.dotEl.style.backgroundColor = meta.accentColor;
    this.dotEl.style.boxShadow = `0 0 10px ${meta.accentColor}`;

    for (const [id, btn] of this.weatherButtons.entries()) {
      btn.classList.toggle('is-active', id === preset);
    }
  }

  public dispose(): void {
    window.clearInterval(this.fpsIntervalId);
    this.unsubPreset();
    this.root.innerHTML = '';
  }
}
