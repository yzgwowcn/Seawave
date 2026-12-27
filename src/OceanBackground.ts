import type { SceneFrame } from './environment/SolarClock';
import { Experience } from './core/Experience';
import { PerformanceSnapshot } from './core/PerformanceMonitor';
import { BenchmarkOptions } from './core/BenchmarkRunner';
import {
  EnvironmentState,
  OceanDebugView,
  QualitySetting,
  WeatherPresetName,
} from './environment/EnvironmentState';
import { TransitionOptions } from './environment/WeatherSystem';

export interface OceanBackgroundOptions {
  container: HTMLElement | null;
  weather?: WeatherPresetName;
  quality?: QualitySetting;
  interactive?: boolean;
  captureMode?: boolean;
  seed?: number;
}

/**
 * Clean, framework-agnostic public JavaScript/TypeScript API for embedding
 * Seawave into React, Vue, Svelte, or plain HTML fullscreen web backgrounds.
 */
export class OceanBackground {
  public readonly experience: Experience;

  constructor(options: OceanBackgroundOptions) {
    if (!options.container) {
      throw new Error('OceanBackground requires a valid container HTMLElement.');
    }

    this.experience = new Experience({
      container: options.container,
      weather: options.weather ?? 'sunny',
      quality: options.quality ?? 'auto',
      interactive: options.interactive ?? true,
      captureMode: options.captureMode,
      seed: options.seed,
    });
  }

  public get state(): EnvironmentState {
    return this.experience.solar.resolve(this.experience.weather.state, 0);
  }

  /** A null frame restores the original weather-preset lighting. */
  public setSceneFrame(frame: SceneFrame | null): void {
    this.experience.solar.set(frame);
  }

  public get weather(): WeatherPresetName {
    return this.experience.weather.preset;
  }

  public get fps(): number {
    return this.experience.time.smoothedFps;
  }

  public getPerformanceSnapshot(): PerformanceSnapshot {
    return this.experience.getPerformanceSnapshot();
  }

  public startBenchmark(options?: BenchmarkOptions): void {
    this.experience.startBenchmark(options);
  }

  public cancelBenchmark(): void {
    this.experience.cancelBenchmark();
  }

  public setWeather(
    preset: WeatherPresetName,
    options?: TransitionOptions
  ): void {
    this.experience.setWeather(preset, options);
  }

  public setQuality(quality: QualitySetting): void {
    this.experience.quality.setSetting(quality);
  }

  public setInteractive(enabled: boolean): void {
    this.experience.camera.setInteractive(enabled);
  }

  public setWindSpeed(speed: number): void {
    this.experience.weather.setOverride('windSpeed', Math.max(0.5, Math.min(30, speed)));
  }

  public setSunElevation(elevationDeg: number): void {
    this.setSceneFrame(null);
    this.experience.weather.setOverride(
      'sunElevation',
      Math.max(-90, Math.min(90, elevationDeg))
    );
  }

  public setSunAzimuth(azimuthDeg: number): void {
    this.setSceneFrame(null);
    this.experience.weather.setOverride(
      'sunAzimuth',
      Math.max(-180, Math.min(180, azimuthDeg))
    );
  }

  public setRainIntensity(intensity: number): void {
    this.experience.weather.setOverride(
      'rainIntensity',
      Math.max(0, Math.min(1, intensity))
    );
  }

  public setCloudCoverage(coverage: number): void {
    this.experience.weather.setOverride(
      'cloudCoverage',
      Math.max(0, Math.min(1, coverage))
    );
  }

  public setFogDensity(density: number): void {
    this.experience.weather.setOverride(
      'fogDensity',
      Math.max(0, Math.min(1.5, density))
    );
  }

  public setFoamCoverage(coverage: number): void {
    this.experience.weather.setOverride(
      'foamCoverage',
      Math.max(0, Math.min(1.5, coverage))
    );
  }

  public setExposure(exposure: number): void {
    this.experience.weather.setOverride(
      'exposure',
      Math.max(0.4, Math.min(1.8, exposure))
    );
  }

  public setDebugView(view: OceanDebugView): void {
    this.experience.weather.setOverride('debugView', view);
  }

  public setLightningEnabled(enabled: boolean): void {
    this.experience.weather.setOverride('lightningEnabled', enabled);
  }

  public setLensDropsEnabled(enabled: boolean): void {
    this.experience.rainRipples.lensDropsEnabled = enabled;
  }

  public triggerLightning(): void {
    this.experience.lightning.triggerNow(this.experience.weather.state);
  }

  public pause(): void {
    this.experience.pause();
  }

  public resume(): void {
    this.experience.resume();
  }

  public destroy(): void {
    this.experience.destroy();
  }
}
