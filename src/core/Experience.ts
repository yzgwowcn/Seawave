import * as THREE from 'three';
import {
  QualitySetting,
  WeatherPresetName,
} from '../environment/EnvironmentState';
import { TransitionOptions, WeatherSystem } from '../environment/WeatherSystem';
import { Sky } from '../environment/Sky';
import { Clouds } from '../environment/Clouds';
import { Atmosphere } from '../environment/Atmosphere';
import { Ocean } from '../ocean/Ocean';
import { Shoreline } from '../ocean/Shoreline';
import { Rain } from '../weather/Rain';
import { RainRipples } from '../weather/RainRipples';
import { SeaSpray } from '../weather/SeaSpray';
import { Lightning } from '../weather/Lightning';
import { PostProcessing } from '../postprocessing/PostProcessing';
import { Renderer } from './Renderer';
import { Camera } from './Camera';
import { Time } from './Time';
import { QualityManager } from './QualityManager';
import { PerformanceMonitor, PerformanceSnapshot } from './PerformanceMonitor';
import { BenchmarkOptions, BenchmarkRunner } from './BenchmarkRunner';

export interface ExperienceOptions {
  container: HTMLElement;
  weather?: WeatherPresetName;
  quality?: QualitySetting;
  interactive?: boolean;
}

/**
 * Central real-time simulation orchestrator managing scene graph, GPU resources,
 * weather transitions, lifecycle (pause/resume/visibility), render loop,
 * async GPU/CPU performance monitoring, and deterministic local hardware benchmarking.
 */
export class Experience {
  public readonly scene: THREE.Scene;
  public readonly renderer: Renderer;
  public readonly camera: Camera;
  public readonly time: Time;
  public readonly quality: QualityManager;
  public readonly weather: WeatherSystem;
  public readonly perfMonitor: PerformanceMonitor;
  public readonly benchmark: BenchmarkRunner;

  public readonly sky: Sky;
  public readonly clouds: Clouds;
  public readonly atmosphere: Atmosphere;
  public readonly ocean: Ocean;
  public readonly shoreline: Shoreline;
  public readonly rain: Rain;
  public readonly rainRipples: RainRipples;
  public readonly seaSpray: SeaSpray;
  public readonly lightning: Lightning;
  public readonly postProcessing: PostProcessing;

  private rafId: number | null = null;
  private disposed = false;
  private userPaused = false;
  private benchmarkLocked = false;
  private lastDrawCalls = 0;
  private lastTriangles = 0;

  private readonly onResizeBound: () => void;
  private readonly onVisibilityChangeBound: () => void;
  private readonly unsubQuality: () => void;

  constructor(options: ExperienceOptions) {
    this.time = new Time();
    this.quality = new QualityManager(options.quality ?? 'auto');
    this.weather = new WeatherSystem(options.weather ?? 'sunny');

    this.scene = new THREE.Scene();
    this.renderer = new Renderer(options.container, this.quality);
    // Manual reset once per frame so renderer.info accumulates FFT + Foam + Scene + Post passes accurately!
    this.renderer.instance.info.autoReset = false;

    this.perfMonitor = new PerformanceMonitor(this.renderer.gl);

    const width = options.container.clientWidth || window.innerWidth;
    const height = options.container.clientHeight || window.innerHeight;
    this.camera = new Camera(
      width / Math.max(1, height),
      options.interactive ?? true
    );

    const profile = this.quality.profile;

    // 1. Sky & Volumetric Clouds & Distant Rain Curtains
    this.sky = new Sky();
    this.clouds = new Clouds(profile);
    this.atmosphere = new Atmosphere();
    this.scene.add(this.sky.mesh);
    this.scene.add(this.clouds.mesh);
    this.scene.add(this.atmosphere.group);

    // 2. Coastal Shoreline, Wet Sand, Basalt Rocks & Distant Horizon Islands
    this.shoreline = new Shoreline();
    this.scene.add(this.shoreline.group);

    // 3. Multi-Scale Physically-Based Ocean
    this.ocean = new Ocean(this.renderer.supportsFloatRT, profile);
    this.scene.add(this.ocean.mesh);

    // 4. GPU Weather Particle Systems & Storm Lightning
    this.rain = new Rain(profile);
    this.rainRipples = new RainRipples();
    this.seaSpray = new SeaSpray(profile);
    this.lightning = new Lightning();
    this.scene.add(this.rain.group);
    this.scene.add(this.seaSpray.mesh);

    // 5. HDR Linear Post-Processing Pipeline
    this.postProcessing = new PostProcessing(
      this.renderer.instance,
      this.scene,
      this.camera.instance,
      width,
      height,
      this.renderer.supportsFloatRT,
      profile
    );

    // Attach non-intrusive async GPU timer query hooks per render pass
    this.attachGpuPassHooks();

    // 6. Local Hardware Benchmark Runner
    this.benchmark = new BenchmarkRunner({
      getCurrentStateSnapshot: () => ({
        weather: this.weather.preset,
        qualitySetting: this.quality.setting,
        dynamicScale: this.quality.dynamicScale,
        interactive: this.camera.isInteractive,
      }),
      prepareWeatherForBenchmark: (preset) => {
        this.weather.setWeather(preset, { duration: 0 });
        this.ocean.foam.resetHistory();
      },
      lockForBenchmark: (locked) => {
        this.benchmarkLocked = locked;
        this.camera.setBenchmarkLock(locked);
        if (locked) {
          this.quality.dynamicScale = 1.0;
          this.handleResize();
          this.resume();
        }
      },
      restoreAfterBenchmark: (saved) => {
        this.quality.setSetting(saved.qualitySetting);
        this.quality.dynamicScale = saved.dynamicScale;
        this.handleResize();
        this.camera.setInteractive(saved.interactive);
        this.weather.setWeather(saved.weather, { duration: 0 });
        this.ocean.foam.resetHistory();
      },
      getEnvironmentMetadata: () => {
        const snap = this.getPerformanceSnapshot();
        return {
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
          webglRenderer: snap.webglRenderer,
          isSoftwareRenderer: this.quality.isSoftwareRenderer,
          internalResolution: `${snap.internalWidth}x${snap.internalHeight}`,
          nativeDpr: Number(snap.nativeDpr.toFixed(2)),
          effectiveDpr: Number(snap.effectiveDpr.toFixed(2)),
          qualityPreset: snap.qualityPreset,
          foamSimResolution: `${snap.foamSimResolution}x${snap.foamSimResolution} (${snap.foamCmPerTexel.toFixed(1)} cm/px)`,
          activeRenderTargets: snap.activeRenderTargets,
          estimatedRtMemoryMB: Number(snap.estimatedRtMemoryMB.toFixed(2)),
          gpuTimingAvailable: snap.gpuTimingAvailable,
          gpuTimingStatus: snap.gpuTimingStatus,
        };
      },
    });

    this.unsubQuality = this.quality.onChange((newProfile) => {
      this.ocean.applyQuality(newProfile);
      this.clouds.applyQuality(newProfile);
      this.rain.applyQuality(newProfile);
      this.seaSpray.applyQuality(newProfile);
      this.postProcessing.applyQuality(newProfile);
      this.handleResize();
    });

    this.onResizeBound = () => this.handleResize();
    this.onVisibilityChangeBound = () => this.handleVisibilityChange();

    window.addEventListener('resize', this.onResizeBound, { passive: true });
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);

    this.handleResize();
    this.startLoop();
  }

  private attachGpuPassHooks(): void {
    if (!this.perfMonitor.gpuTimingSupported) return;

    this.sky.mesh.onBeforeRender = () => {
      this.perfMonitor.beginGpuPass('skyPass');
    };
    this.sky.mesh.onAfterRender = () => {
      this.perfMonitor.endGpuPass('skyPass');
    };

    this.clouds.mesh.onBeforeRender = () => {
      this.perfMonitor.beginGpuPass('skyPass');
    };
    this.clouds.mesh.onAfterRender = () => {
      this.perfMonitor.endGpuPass('skyPass');
    };

    this.ocean.mesh.onBeforeRender = () => {
      this.perfMonitor.beginGpuPass('oceanShading');
    };
    this.ocean.mesh.onAfterRender = () => {
      this.perfMonitor.endGpuPass('oceanShading');
    };
  }

  public getPerformanceSnapshot(): PerformanceSnapshot {
    const p = this.quality.profile;
    const presetLabel =
      this.quality.setting === 'auto'
        ? `${p.tier.toUpperCase()} (auto)`
        : `${p.tier.toUpperCase()} (fixed)`;

    return this.perfMonitor.getSnapshot({
      renderer: this.renderer.instance,
      effectiveDpr: this.quality.getEffectivePixelRatio(),
      qualityPreset: presetLabel,
      foamSimSize: this.ocean.foam.simulationResolution,
      foamFieldSize: this.ocean.foam.fieldSize,
      foamDetailSize: this.ocean.foam.detailResolution,
      fftEnabled: this.ocean.spectrum.fftEnabled,
      fftSize: p.fftSize,
      bloomEnabled: p.bloomEnabled,
      supportsFloatRT: this.renderer.supportsFloatRT,
      drawCalls: this.lastDrawCalls,
      triangleCount: this.lastTriangles,
    });
  }

  public startBenchmark(options?: BenchmarkOptions): void {
    if (this.userPaused || this.time.paused) {
      this.resume();
    }
    this.benchmark.start(options);
  }

  public cancelBenchmark(): void {
    this.benchmark.cancel();
  }

  public setWeather(
    preset: WeatherPresetName,
    options?: TransitionOptions
  ): void {
    this.weather.setWeather(preset, options);
  }

  public pause(): void {
    this.userPaused = true;
    this.time.pause();
  }

  public resume(): void {
    this.userPaused = false;
    if (!document.hidden) {
      this.time.resume();
    }
  }

  public handleResize(): void {
    if (this.disposed) return;
    const { width, height, dpr } = this.renderer.resize();
    this.camera.resize(width, height);
    this.postProcessing.setSize(width, height, dpr);
  }

  private handleVisibilityChange(): void {
    if (document.hidden) {
      this.time.pause();
    } else if (!this.userPaused) {
      this.time.resume();
    }
  }

  private startLoop(): void {
    const animate = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(animate);
      this.step(now);
    };
    this.rafId = requestAnimationFrame(animate);
  }

  public step(now: number = performance.now()): void {
    if (this.disposed) return;
    const delta = this.time.tick(now);
    if (this.time.paused) return;

    const cpuStart = performance.now();
    this.renderer.instance.info.reset();
    this.perfMonitor.beginFrame(now);

    const elapsed = this.time.elapsed;
    const state = this.weather.state;

    // 1. Update smooth staggered weather transitions & stochastic lightning
    this.weather.update(delta);
    this.lightning.update(state, delta);
    this.rainRipples.update(state);

    // 2. Adaptive quality & dynamic resolution (disabled during locked Benchmark)
    if (!this.benchmarkLocked && this.quality.update(delta, this.time.smoothedFps)) {
      this.handleResize();
    }

    // 3. First-person coastal camera breathing & mouse parallax
    this.camera.update(
      elapsed,
      delta,
      this.time.isReducedMotion,
      state.windSpeed
    );
    const camPos = this.camera.instance.position;

    // 4. Sync ACES Filmic exposure with EnvironmentState
    this.renderer.setExposure(state.exposure);

    // 5. Update unified visual subsystems (Ocean times FFT Geometry + Foam Sim passes asynchronously)
    this.sky.update(state, camPos);
    this.clouds.update(state, camPos, elapsed);
    this.atmosphere.update(state, elapsed);
    this.ocean.update(
      this.renderer.instance,
      state,
      camPos,
      elapsed,
      delta,
      this.perfMonitor
    );
    this.shoreline.update(
      state,
      camPos,
      elapsed,
      this.renderer.instance,
      this.ocean.foam.historyTexture,
      this.ocean.foam.detailTexture
    );
    this.rain.update(state, camPos, elapsed);
    this.seaSpray.update(state, camPos, elapsed);

    this.postProcessing.update(
      elapsed,
      state.rainIntensity,
      this.rainRipples.lensDropsEnabled,
      state.sunIntensity
    );

    // 6. Render full HDR scene through EffectComposer (Sky & Ocean hooks run inside RenderPass; Post/Other measured cleanly)
    this.perfMonitor.beginGpuPass('otherPasses');
    this.postProcessing.render();
    this.perfMonitor.endGpuPass('otherPasses');

    this.lastDrawCalls = this.renderer.instance.info.render.calls;
    this.lastTriangles = this.renderer.instance.info.render.triangles;

    const cpuDurationMs = performance.now() - cpuStart;
    this.perfMonitor.endFrame(cpuDurationMs);

    if (this.benchmark.isRunning) {
      this.benchmark.onFrame(
        now,
        this.perfMonitor.lastFrameTimeMs,
        cpuDurationMs,
        this.perfMonitor.lastGpuFrameTimeMs,
        this.perfMonitor.lastGpuPassTimings
      );
    }
  }

  public destroy(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    window.removeEventListener('resize', this.onResizeBound);
    document.removeEventListener(
      'visibilitychange',
      this.onVisibilityChangeBound
    );
    this.unsubQuality();

    this.perfMonitor.dispose();
    this.camera.dispose();
    this.sky.dispose();
    this.clouds.dispose();
    this.atmosphere.dispose();
    this.shoreline.dispose();
    this.ocean.dispose();
    this.rain.dispose();
    this.seaSpray.dispose();
    this.postProcessing.dispose();
    this.renderer.dispose();
  }
}
