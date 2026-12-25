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

export interface ExperienceOptions {
  container: HTMLElement;
  weather?: WeatherPresetName;
  quality?: QualitySetting;
  interactive?: boolean;
}

/**
 * Central real-time simulation orchestrator managing scene graph, GPU resources,
 * weather transitions, lifecycle (pause/resume/visibility), and render loop.
 */
export class Experience {
  public readonly scene: THREE.Scene;
  public readonly renderer: Renderer;
  public readonly camera: Camera;
  public readonly time: Time;
  public readonly quality: QualityManager;
  public readonly weather: WeatherSystem;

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

  private readonly onResizeBound: () => void;
  private readonly onVisibilityChangeBound: () => void;
  private readonly unsubQuality: () => void;

  constructor(options: ExperienceOptions) {
    this.time = new Time();
    this.quality = new QualityManager(options.quality ?? 'auto');
    this.weather = new WeatherSystem(options.weather ?? 'sunny');

    this.scene = new THREE.Scene();
    this.renderer = new Renderer(options.container, this.quality);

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

    const elapsed = this.time.elapsed;
    const state = this.weather.state;

    // 1. Update smooth staggered weather transitions & stochastic lightning
    this.weather.update(delta);
    this.lightning.update(state, delta);
    this.rainRipples.update(state);

    // 2. Adaptive quality & dynamic resolution
    if (this.quality.update(delta, this.time.smoothedFps)) {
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

    // 5. Update unified visual subsystems (Ocean steps Ping-Pong Foam RT first so Shoreline rocks read live wash wetness)
    this.sky.update(state, camPos);
    this.clouds.update(state, camPos, elapsed);
    this.atmosphere.update(state, elapsed);
    this.ocean.update(this.renderer.instance, state, camPos, elapsed, delta);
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

    // 6. Render full HDR scene through EffectComposer
    this.postProcessing.render();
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
