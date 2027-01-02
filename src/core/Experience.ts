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
import { CoastShaderUniformBinding, Shoreline } from '../ocean/Shoreline';
import {
  RockDistanceField,
  getSdfConfigForTier,
} from '../ocean/RockDistanceField';
import {
  CoastFrame,
  CoastalInteraction,
} from '../ocean/CoastalInteraction';
import { SolarClock } from '../environment/SolarClock';
import { Rain } from '../weather/Rain';
import { RainRipples } from '../weather/RainRipples';
import { SeaSpray } from '../weather/SeaSpray';
import { RockSplash } from '../weather/RockSplash';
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
  /** Explicit capture/test mode: stops RAF auto-stepping so deterministic tests control frame advancement */
  captureMode?: boolean;
  seed?: number;
}

/**
 * Central real-time simulation orchestrator (Seawave V4.2).
 * Manages scene graph, seabed-anchored rocks, baked 3D rock SDF, world-space
 * coastal contact/flow/foam/wetness/splash pipeline, deterministic frame ordering,
 * async GPU/CPU performance profiling, and local hardware benchmarking.
 */
export class Experience {
  public readonly scene: THREE.Scene;
  public readonly renderer: Renderer;
  public readonly camera: Camera;
  public readonly time: Time;
  public readonly quality: QualityManager;
  public readonly solar = new SolarClock();
  public readonly weather: WeatherSystem;
  public readonly perfMonitor: PerformanceMonitor;
  public readonly benchmark: BenchmarkRunner;

  public readonly sky: Sky;
  public readonly clouds: Clouds;
  public readonly atmosphere: Atmosphere;
  public readonly shoreline: Shoreline;
  public rockSdf: RockDistanceField;
  public readonly coastalInteraction: CoastalInteraction;
  public readonly ocean: Ocean;
  public readonly rain: Rain;
  public readonly rainRipples: RainRipples;
  public readonly seaSpray: SeaSpray;
  public readonly rockSplash: RockSplash;
  public readonly lightning: Lightning;
  public readonly postProcessing: PostProcessing;

  private rafId: number | null = null;
  private disposed = false;
  private userPaused = false;
  private benchmarkLocked = false;
  private captureMode = false;
  private renderFrameIdCounter = 0;
  private simulationStepIdCounter = 0;
  private lastDrawCalls = 0;
  private lastTriangles = 0;

  /** Optional host integration. The demo has no embedded scheduling or pose overrides. */
  public hostFrame?: (now:number, dt:number) => void;
  public hostSubmitted?: () => void;
  private resizeTimer = 0;
  private programsPrimed = false;
  private pollStartup?: () => boolean;
  public firstSubmitMs = 0;
  private readonly onResizeBound: () => void;
  private readonly onVisibilityChangeBound: () => void;
  private readonly unsubQuality: () => void;

  constructor(options: ExperienceOptions) {
    this.captureMode = Boolean(options.captureMode);
    this.time = new Time();
    this.quality = new QualityManager(options.quality ?? 'auto');
    this.weather = new WeatherSystem(options.weather ?? 'sunny');

    this.scene = new THREE.Scene();
    this.renderer = new Renderer(options.container, this.quality);
    // Manual reset once per frame so renderer.info accumulates all passes accurately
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
    this.clouds = new Clouds(profile, this.renderer.supportsFloatRT);
    this.atmosphere = new Atmosphere();
    this.scene.add(this.sky.mesh);
    this.scene.add(this.clouds.mesh);
    this.scene.add(this.atmosphere.group);

    // 2. Coastal Shoreline, Wet Sand, Anchored Geological Rocks & Distant Horizon Islands
    this.shoreline = new Shoreline(profile.tier);
    this.scene.add(this.shoreline.group);

    // 3. Baked Horizontal Cross-Section Rock Distance Field & Coastal Interaction Subsystem
    this.rockSdf = new RockDistanceField(
      this.shoreline.rockMeshesData,
      getSdfConfigForTier(profile.tier)
    );
    this.coastalInteraction = new CoastalInteraction(
      this.renderer.supportsFloatRT,
      profile,
      this.rockSdf
    );
    this.coastalInteraction.setSyncSegmentReadback(this.captureMode);

    // 4. Multi-Scale Physically-Based Ocean
    this.ocean = new Ocean(this.renderer.supportsFloatRT, profile);
    this.scene.add(this.ocean.mesh);

    // 5. GPU Weather Particle Systems, Impact-Triggered Rock Splash & Storm Lightning
    this.rain = new Rain(profile);
    this.rainRipples = new RainRipples();
    this.seaSpray = new SeaSpray(profile,this.renderer.supportsFloatRT,this.ocean.sprayUniforms);
    this.rockSplash = new RockSplash(
      profile,
      this.rockSdf,
      options.seed ?? 4201
    );
    this.lightning = new Lightning();
    this.scene.add(this.rain.group);
    this.scene.add(this.seaSpray.mesh);
    this.scene.add(this.rockSplash.mesh);

    // 6. HDR Linear Post-Processing Pipeline
    this.postProcessing = new PostProcessing(
      this.renderer.instance,
      this.scene,
      this.camera.instance,
      width,
      height,
      this.renderer.supportsFloatRT,
      profile
    );

    // Attach exclusive nested GPU timer query hooks per render pass
    this.attachGpuPassHooks();

    // 7. Local Hardware Benchmark Runner (Section 11 & V4.2.1 Section 3.2 full state restore)
    this.benchmark = new BenchmarkRunner({
      getCurrentStateSnapshot: () => ({
        weather: this.weather.preset,
        qualitySetting: this.quality.setting,
        dynamicScale: this.quality.dynamicScale,
        interactive: this.camera.isInteractive,
        paused: this.userPaused || this.time.paused,
        lightningEnabled: this.weather.state.lightningEnabled,
        debugView: this.weather.state.debugView,
        cameraSnapshot: this.camera.captureSnapshot(),
        weatherSnapshot: this.weather.captureSnapshot(),
      }),
      prepareWeatherForBenchmark: (preset) => {
        this.weather.setWeather(preset, { duration: 0 });
        this.weather.setOverride('debugView', 0);
        this.weather.setOverride('lightningEnabled', false);
        this.weather.setOverride('lightningFlash', 0);
        this.ocean.spectrum.resetFftHistory();
        this.ocean.foam.resetHistory('clear');
        this.shoreline.swash.reset();
        this.seaSpray.reset();
        this.coastalInteraction.reset('benchmark');
        this.rockSplash.reset();
      },
      lockForBenchmark: (locked) => {
        this.benchmarkLocked = locked;
        this.camera.setBenchmarkLock(locked);
        if (locked) {
          this.quality.dynamicScale = 1.0;
          this.handleResize();
          this.resume();
          this.perfMonitor.clearCompletedQueue();
        }
      },
      restoreAfterBenchmark: (saved) => {
        this.quality.setSetting(saved.qualitySetting);
        this.quality.dynamicScale = saved.dynamicScale;
        this.handleResize();
        if (saved.cameraSnapshot) {
          this.camera.restoreSnapshot(
            saved.cameraSnapshot as ReturnType<Camera['captureSnapshot']>
          );
        } else {
          this.camera.setInteractive(saved.interactive);
        }
        if (saved.weatherSnapshot) {
          this.weather.restoreSnapshot(
            saved.weatherSnapshot as ReturnType<WeatherSystem['captureSnapshot']>
          );
        } else {
          this.weather.setWeather(saved.weather, { duration: 0 });
          this.weather.setOverride('lightningEnabled', saved.lightningEnabled);
          this.weather.setOverride('debugView', saved.debugView);
        }
        this.ocean.spectrum.resetFftHistory();
        this.ocean.foam.resetHistory('clear');
        this.shoreline.swash.reset();
        this.seaSpray.reset();
        this.coastalInteraction.reset('restore');
        this.rockSplash.reset();
        if (saved.paused) {
          this.pause();
        } else {
          this.resume();
        }
      },
      getEnvironmentMetadata: () => {
        const snap = this.getPerformanceSnapshot();
        return {
          userAgent:
            typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
          webglRenderer: snap.webglRenderer,
          isSoftwareRenderer: this.quality.isSoftwareRenderer,
          internalResolution: `${snap.internalWidth}x${snap.internalHeight}`,
          nativeDpr: Number(snap.nativeDpr.toFixed(2)),
          effectiveDpr: Number(snap.effectiveDpr.toFixed(2)),
          qualityPreset: snap.qualityPreset,
          foamSimResolution: `${snap.foamSimResolution}x${snap.foamSimResolution} (${snap.foamCmPerTexel.toFixed(1)} cm/px)`,
          coastGridLabel: snap.coastGridLabel,
          activeRenderTargets: snap.activeRenderTargets,
          estimatedRtMemoryMB: Number(snap.estimatedRtMemoryMB.toFixed(2)),
          estimatedCoastMemoryMB: Number(snap.estimatedCoastMemoryMB.toFixed(2)),
          fallbackReason: snap.fallbackReason,
          gpuTimingAvailable: snap.gpuTimingAvailable,
          gpuTimingStatus: snap.gpuTimingStatus,
        };
      },
      getGpuQueryCounters: () => this.perfMonitor.getQueryCounters(),
      getPendingGpuCountForRun: (runId) =>
        this.perfMonitor.getPendingCountForRun(runId),
    });

    this.unsubQuality = this.quality.onChange((newProfile, tierChanged) => {
      if (!tierChanged) {
        this.handleResize();
        return;
      }
      const rockMeshes = this.shoreline.applyQuality(newProfile);
      const oldSdf = this.rockSdf;
      this.rockSdf = new RockDistanceField(
        rockMeshes,
        getSdfConfigForTier(newProfile.tier)
      );
      oldSdf.dispose();

      this.coastalInteraction.applyQuality(newProfile, this.rockSdf);
      this.rockSplash.applyQuality(newProfile, this.rockSdf);
      this.ocean.applyQuality(newProfile);
      this.clouds.applyQuality(newProfile);
      this.rain.applyQuality(newProfile);
      this.seaSpray.applyQuality(newProfile);
      this.postProcessing.applyQuality(newProfile);
      this.handleResize();
    });

    this.renderer.onContextRestored(() => {
      this.pollStartup = undefined;
      this.ocean.finishPreview();
      this.ocean.foam.invalidateDetails();
      this.perfMonitor.resetContext();
      this.ocean.foam.resetHistory('clear');
      this.shoreline.swash.reset();
      this.seaSpray.reset();
      this.coastalInteraction.reset('restore');
      this.rockSplash.reset();
    });

    this.onResizeBound = () => {
      if(!this.quality.mobileAuto) return this.handleResize();
      clearTimeout(this.resizeTimer);
      this.resizeTimer=window.setTimeout(()=>this.handleResize(),125);
    };
    this.onVisibilityChangeBound = () => this.handleVisibilityChange();

    window.addEventListener('resize', this.onResizeBound, { passive: true });
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);

    this.handleResize();

    if (!this.captureMode) {
      this.startLoop();
    } else {
      this.userPaused = true;
      this.time.pause();
    }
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
    const presetLabel = this.quality.mobileAuto ? this.quality.budget.name :
      this.quality.setting === 'auto'
        ? `${p.tier.toUpperCase()} (auto)`
        : `${p.tier.toUpperCase()} (fixed)`;

    return this.perfMonitor.getSnapshot({
      renderer: this.renderer.instance,
      effectiveDpr: this.postProcessing.composer.readBuffer.width / Math.max(1,this.renderer.canvas.clientWidth),
      renderSize: [this.postProcessing.composer.readBuffer.width,this.postProcessing.composer.readBuffer.height],
      qualityPreset: presetLabel,
      foamSimSize: this.ocean.foam.simulationResolution,
      foamFieldSize: this.ocean.foam.fieldSize,
      foamDetailSize: this.ocean.foam.detailResolution,
      noiseTileBytes: this.ocean.foam.noiseTileBytes,
      fftEnabled: this.ocean.spectrum.fftEnabled,
      fftSize: p.fftSize,
      bloomEnabled: p.bloomEnabled && this.renderer.supportsFloatRT,
      cloudPixels: this.clouds.pixelCount,
      swashBytes: this.shoreline.swash.memoryBytes,
      sprayBytes: this.seaSpray.memoryBytes,
      supportsFloatRT: this.renderer.supportsFloatRT,
      drawCalls: this.lastDrawCalls,
      triangleCount: this.lastTriangles,
      coastEstimate: this.coastalInteraction.getMemoryEstimate(
        this.renderer.capabilities.fallbackReason
      ),
    });
  }

  public clearAllCoastalHistory(): void {
    this.ocean.spectrum.resetFftHistory();
    this.ocean.foam.resetHistory('clear');
    this.shoreline.swash.reset();
    this.seaSpray.reset();
    this.coastalInteraction.reset('init');
    this.rockSplash.reset();
  }

  public startBenchmark(options?: BenchmarkOptions): void {
    // The benchmark lock resumes after capturing the user’s pause state.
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
    if (!document.hidden && !this.captureMode) {
      this.time.resume();
    }
  }

  public setCaptureMode(enabled: boolean, seed = 4201): void {
    this.captureMode = enabled;
    this.coastalInteraction.setSyncSegmentReadback(enabled);
    if (enabled) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.userPaused = true;
      this.time.pause();
      this.weather.setOverride('lightningEnabled', false);
      this.weather.setOverride('lightningFlash', 0);
      this.rockSplash.setSeed(seed);
    } else if (!this.disposed && this.rafId === null) {
      this.userPaused = false;
      this.time.resume();
      this.startLoop();
    }
  }

  public handleResize(): void {
    if (this.disposed) return;
    const { width, height, dpr } = this.renderer.resize();
    this.camera.resize(width, height);
    const mobile=this.quality.mobileAuto;
    const b=this.quality.budget;
    const sceneRatio=mobile?b.ratios(width,height,devicePixelRatio).render:dpr;
    if (mobile) this.clouds.setSize(width * sceneRatio, height * sceneRatio, b.level);
    else this.clouds.setSize(this.renderer.canvas.width, this.renderer.canvas.height);
    this.postProcessing.setSize(width,height,sceneRatio,mobile&&sceneRatio<dpr&&b.testMode!=='linear'?b.mode.sharp:0);
  }

  private handleVisibilityChange(): void {
    if (this.captureMode) return;
    this.quality.budget.reset();
    if (document.hidden) {
      this.time.pause();
    } else if (!this.userPaused) {
      this.time.resume();
    }
  }

  // Only the embedded view uses a temporary surface. Submit both sets of
  // programs now, then poll from the existing RAF so pause and destroy apply.
  private primeBackground(): void {
    const {gl, instance:r} = this.renderer;
    const ext = gl.getExtension('KHR_parallel_shader_compile');
    if (!ext || !r.info.programs || gl.isContextLost()) return;
    const prev = r.getRenderTarget();
    try {
      r.setRenderTarget(this.postProcessing.composer.readBuffer);
      const first = r.info.programs.length;
      r.compile(this.ocean.mesh, this.camera.instance, this.scene);
      const surface = r.info.programs.slice(first);
      if (!surface.length) return;
      this.ocean.beginPreview();
      const start = r.info.programs.length;
      r.compile(this.scene, this.camera.instance);
      this.clouds.compile(r, this.camera.instance);
      this.coastalInteraction.warmup(r);
      this.ocean.foam.warmup(r);
      const preview = r.info.programs.slice(start);
      const ready = (p: typeof surface[number]) =>
        gl.getProgramParameter(p.program, ext.COMPLETION_STATUS_KHR);
      this.pollStartup = () => {
        if (gl.isContextLost()) return false;
        while (preview.length && ready(preview[0])) preview.shift();
        if (preview.length) return false;
        if (surface.every(ready)) {
          this.ocean.finishPreview();
          this.pollStartup = undefined;
        }
        return true;
      };
      this.programsPrimed = true;
    } catch (error) {
      this.ocean.finishPreview();
      console.warn('Background preview unavailable', error);
    } finally {
      r.setRenderTarget(prev);
    }
  }

  private startLoop(): void {
    const animate = (now: number) => {
      if (this.disposed || this.captureMode) return;
      this.rafId = requestAnimationFrame(animate);
      if(this.time.paused) return;
      if (this.pollStartup && !this.pollStartup()) return;
      if(this.quality.mobileAuto && !this.benchmarkLocked && !this.quality.budget.due(now)) return;
      this.step(now);
    };
    const warm = async () => {
      const r=this.renderer.instance;
      if (this.hostFrame) {
        this.primeBackground();
      } else if (this.quality.mobileAuto && r.extensions.has('KHR_parallel_shader_compile') && !this.disposed) {
        const prev=r.getRenderTarget();
        try {
          this.ocean.setDiagnosticMode(this.weather.state.debugView>0);
          r.setRenderTarget(this.postProcessing.composer.readBuffer);
          const ready=r.compileAsync(this.scene,this.camera.instance);
          this.clouds.compile(r,this.camera.instance);
          this.coastalInteraction.warmup(r);
          this.ocean.foam.warmup(r);
          r.setRenderTarget(prev);
          await ready;
          this.programsPrimed = true;
        } catch(e) {
          r.setRenderTarget(prev);
          console.warn('Deferred compilation unavailable',e);
        }
      }
      if(!this.disposed&&!this.captureMode)this.rafId=requestAnimationFrame(animate);
    };
    // Let the browser paint the loading message before compiling WebGL programs.
    this.rafId = requestAnimationFrame(() => {
      if (!this.disposed && !this.captureMode) void warm();
    });
  }

  /**
   * Advances exactly one deterministic simulation step (dt seconds) and optionally renders the frame.
   * Used by DebugPanel single-frame stepping and headless capture scripts (Section 12.2).
   * When dt === 0, simulationStepId does NOT increment so coastal/FFT/particle state stays frozen!
   */
  public stepManualFrame(dt: number, renderFrame = true): void {
    if (this.disposed) return;
    const clampedDt = Math.max(0, dt);
    this.time.delta = clampedDt;
    this.time.elapsed += clampedDt;
    this.executeFrame(performance.now(), clampedDt, this.time.elapsed, renderFrame);
  }

  public step(now: number = performance.now()): void {
    if (this.disposed) return;
    const delta = this.time.tick(now);
    if (this.time.paused) return;
    this.executeFrame(now, delta, this.time.elapsed, true);
  }

  public get simulationStepId(): number {
    return this.simulationStepIdCounter;
  }

  public get renderFrameId(): number {
    return this.renderFrameIdCounter;
  }

  private executeFrame(
    now: number,
    delta: number,
    elapsed: number,
    renderFrame: boolean
  ): void {
    const cpuStart = performance.now();
    this.renderFrameIdCounter++;
    const renderFrameId = this.renderFrameIdCounter;
    if (delta > 0 || this.simulationStepIdCounter === 0) {
      this.simulationStepIdCounter++;
    }
    const simulationStepId = this.simulationStepIdCounter;

    // Queue links together before the first draw asks for uniforms. With KHR
    // parallel compilation the ocean, cloud and simulation programs can overlap.
    if (!this.programsPrimed && renderFrameId === 1 && this.renderer.instance.extensions.has('KHR_parallel_shader_compile')) {
      const renderer = this.renderer.instance;
      this.ocean.setDiagnosticMode(this.weather.state.debugView > 0);
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(this.postProcessing.composer.readBuffer);
      renderer.compile(this.scene, this.camera.instance);
      this.clouds.compile(renderer, this.camera.instance);
      renderer.setRenderTarget(prev);
    }
    this.renderer.instance.info.reset();
    this.perfMonitor.beginFrame(now, {
      runId: this.benchmark.currentRunId,
      presetIndex: this.benchmark.currentPresetIndex,
      weather: this.benchmark.isRunning
        ? this.benchmark.currentWeather
        : this.weather.preset,
      phase: this.benchmark.currentPhase,
      frameId: renderFrameId,
      submitTime: now,
    }, !this.hostFrame || this.benchmarkLocked ? 'passes' :
      this.quality.mobileAuto && !document.hidden ? 'sample' : 'off');

    this.hostFrame?.(now,delta);
    const base = this.weather.state;

    // 1. Update smooth staggered weather transitions & stochastic lightning (skip mutations on dt = 0)
    if (delta > 0) {
      this.weather.update(delta);
      this.lightning.update(base, delta);
    }
    // Reduced motion slows the animation, not the astronomical clock.
    const clockDt = this.captureMode || delta===0 ? delta : Math.min(.1,this.time.frameSeconds);
    const state = this.benchmarkLocked ? base : this.solar.resolve(base, clockDt);
    this.rainRipples.update(state);

    // 2. Adaptive quality & dynamic resolution (disabled during Benchmark or Capture mode)
    if (
      delta > 0 &&
      !this.benchmarkLocked &&
      !this.captureMode &&
      !this.ocean.refining &&
      !(this.hostFrame && document.hidden) &&
      (this.quality.mobileAuto
        ? this.quality.budget.observe(this.time.frameSeconds,this.perfMonitor.lastGpuFrameTimeMs,this.perfMonitor.lastCpuFrameTimeMs)
        : this.quality.update(this.time.frameSeconds, this.time.smoothedFps))
    ) {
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
    // Bounded dark adaptation, independent of lightning and wave highlights.
    const dark = Math.min(1, Math.max(0, -state.sunElevation/14));
    this.renderer.setExposure(state.exposure * (1 + .76*dark*dark*(3-2*dark)));

    // 5. Phase A: Advance Wave Spectrum & prepare single-frame WaveFrame (skip FFT overwrite on dt = 0!)
    const waveFrame = this.ocean.prepareWaveFrame(
      this.renderer.instance,
      state,
      camPos,
      elapsed,
      this.perfMonitor,
      delta > 0
    );

    // 6. Phase B: Advance Coastal Interaction (Surface -> Rise -> Flow/Impact -> Local Rock Foam -> Wetness -> 64x2 Event Summary)
    const coastFrame: CoastFrame = {
      simulationStepId,
      renderFrameId,
      frameId: simulationStepId,
      time: elapsed,
      dt: delta,
      state,
      cameraPos: camPos,
      wave: waveFrame,
    };
    const coastOutputs = this.coastalInteraction.update(
      this.renderer.instance,
      coastFrame,
      this.perfMonitor
    );

    // 7. Phase C: Advance Global 160m Foam History + Unified GPU-Driven Rock Splash
    this.ocean.updateGlobalFoam(
      this.renderer.instance,
      state,
      elapsed,
      delta,
      this.perfMonitor
    );
    this.rockSplash.update(coastFrame, coastOutputs.latestEventBatch);

    // 8. Phase D: Simultaneously bind latest textures to Ocean, Shoreline & Atmospheric subsystems
    const sdfInfo = this.coastalInteraction.sharedSdfUniformValues;
    const coastBinding: CoastShaderUniformBinding = {
      boundsMin: sdfInfo.boundsMin,
      boundsSize: sdfInfo.boundsSize,
      sdfAtlas: sdfInfo.sdfAtlas,
      heightParamsA: sdfInfo.heightParamsA,
      heightParamsB: sdfInfo.heightParamsB,
      atlasInfo: sdfInfo.atlasInfo,
      encoded: sdfInfo.encoded,
      outputs: coastOutputs,
    };

    this.sky.update(state, camPos);
    this.clouds.update(state, this.weather.cloudMotion);
    this.ocean.setCloudMap(this.clouds.texture, this.clouds.mesh.visible);
    this.atmosphere.update(state, elapsed);
    this.ocean.syncUniforms(state, camPos, elapsed, delta, coastBinding);
    this.perfMonitor.beginGpuPass('otherPasses');
    this.shoreline.update(
      state,
      camPos,
      elapsed,
      this.renderer.instance,
      this.ocean.foam.historyTexture,
      this.ocean.foam.detailTexture,
      coastBinding,
      this.clouds.mesh.visible ? this.clouds.texture : undefined,
      delta
    );
    this.seaSpray.update(this.renderer.instance,state,delta);
    this.perfMonitor.endGpuPass('otherPasses');
    this.rain.update(state, camPos, elapsed);


    const debugViewActive = state.debugView > 0;
    if (state.debugView===50 || state.debugView===8) {
      this.rain.group.visible=false;
      this.rockSplash.mesh.visible=false;
      this.atmosphere.group.visible=false;
    }
    this.postProcessing.update(
      elapsed,
      state.rainIntensity,
      this.rainRipples.lensDropsEnabled,
      state.sunIntensity,
      debugViewActive
    );

    // 9. Render full HDR scene through EffectComposer (Sky & Ocean hooks nest cleanly inside otherPasses)
    if (renderFrame) {
      this.perfMonitor.beginGpuPass('skyPass');
      const calm = delta>0 && delta<.022 && state.cloudSpeed<=.62 &&
        state.lightningFlash===0 && !this.weather.isTransitioning &&
        !this.captureMode && state.debugView===0;
      this.clouds.render(this.renderer.instance, this.camera.instance, calm);
      this.perfMonitor.endGpuPass('skyPass');
      this.perfMonitor.beginGpuPass('otherPasses');
      this.shoreline.renderDunes(this.renderer.instance, this.camera.instance);
      this.postProcessing.render();
      if (!this.firstSubmitMs) this.firstSubmitMs = performance.now();
      this.perfMonitor.endGpuPass('otherPasses');
    }

    this.lastDrawCalls = this.renderer.instance.info.render.calls;
    this.lastTriangles = this.renderer.instance.info.render.triangles;

    const cpuDurationMs = performance.now() - cpuStart;
    this.perfMonitor.endFrame(cpuDurationMs);
    if (renderFrame && this.hostSubmitted) this.hostSubmitted();

    if (this.benchmark.isRunning) {
      const completedGpu = this.perfMonitor.consumeCompletedGpuFrames();
      this.benchmark.onFrame(
        now,
        this.perfMonitor.lastFrameTimeMs,
        cpuDurationMs,
        completedGpu
      );
    } else {
      // Prevent unbounded queue growth outside benchmarks
      this.perfMonitor.clearCompletedQueue();
    }
  }

  public destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pollStartup = undefined;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    clearTimeout(this.resizeTimer);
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
    this.coastalInteraction.dispose();
    this.rockSdf.dispose();
    this.ocean.dispose();
    this.rain.dispose();
    this.seaSpray.dispose();
    this.rockSplash.dispose();
    this.postProcessing.dispose();
    this.renderer.dispose();
  }
}
