import { WeatherPresetName, QualitySetting } from '../environment/EnvironmentState';
import { GpuPassTimings } from './PerformanceMonitor';

export const BENCHMARK_WEATHER_ORDER: WeatherPresetName[] = [
  'sunny',
  'windy',
  'rainy',
  'storm',
  'sunset',
  'overcast',
];

export interface BenchmarkOptions {
  warmupSeconds?: number;
  sampleSeconds?: number;
  settleFrames?: number;
  weathers?: WeatherPresetName[];
}

export interface WeatherBenchmarkResult {
  weather: WeatherPresetName;
  sampleCount: number;
  durationSeconds: number;
  averageFps: number;
  medianFrameTimeMs: number;
  p95FrameTimeMs: number;
  p99FrameTimeMs: number;
  onePercentLowFps: number;
  onePercentLowMethod: string;
  avgFrameTimeMs: number;
  avgCpuFrameTimeMs: number;
  gpuTimingAvailable: boolean;
  avgGpuFrameTimeMs: number | null;
  p95GpuFrameTimeMs: number | null;
  avgGpuPassesMs: GpuPassTimings | null;
}

export interface BenchmarkReport {
  version: string;
  timestampIso: string;
  environment: {
    userAgent: string;
    webglRenderer: string;
    isSoftwareRenderer: boolean;
    internalResolution: string;
    nativeDpr: number;
    effectiveDpr: number;
    qualityPreset: string;
    foamSimResolution: string;
    activeRenderTargets: number;
    estimatedRtMemoryMB: number;
    gpuTimingAvailable: boolean;
    gpuTimingStatus: string;
  };
  config: {
    warmupSeconds: number;
    sampleSeconds: number;
    cameraLocked: boolean;
    resolutionLocked: boolean;
    onePercentLowMethod: string;
  };
  results: WeatherBenchmarkResult[];
  summary: {
    overallAverageFps: number;
    worstWeatherByAvgFps: WeatherPresetName;
    bestWeatherByAvgFps: WeatherPresetName;
  };
}

export interface BenchmarkProgress {
  running: boolean;
  currentIndex: number;
  totalWeathers: number;
  currentWeather: WeatherPresetName;
  phase: 'stabilizing' | 'warmup' | 'sampling';
  phaseElapsedSec: number;
  phaseDurationSec: number;
  collectedFrames: number;
}

interface BenchmarkHost {
  getCurrentStateSnapshot(): {
    weather: WeatherPresetName;
    qualitySetting: QualitySetting;
    dynamicScale: number;
    interactive: boolean;
  };
  prepareWeatherForBenchmark(weather: WeatherPresetName): void;
  lockForBenchmark(locked: boolean): void;
  restoreAfterBenchmark(saved: {
    weather: WeatherPresetName;
    qualitySetting: QualitySetting;
    dynamicScale: number;
    interactive: boolean;
  }): void;
  getEnvironmentMetadata(): BenchmarkReport['environment'];
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1)
  );
  return sortedAsc[idx];
}

const ONE_PERCENT_LOW_METHOD =
  '1000 / mean(slowest 1% of sampled frame times, minimum 1 frame)';

/**
 * Deterministic Local Hardware Benchmark Runner (triggered via B key or HUD button).
 * Tests Sunny -> Windy -> Rainy -> Storm -> Sunset -> Overcast sequentially with
 * locked camera, locked internal resolution, locked quality tier, 3s warmup, and 15s sampling.
 */
export class BenchmarkRunner {
  private readonly host: BenchmarkHost;

  private running = false;
  private savedState: {
    weather: WeatherPresetName;
    qualitySetting: QualitySetting;
    dynamicScale: number;
    interactive: boolean;
  } | null = null;

  private weathers: WeatherPresetName[] = [...BENCHMARK_WEATHER_ORDER];
  private warmupSec = 3.0;
  private sampleSec = 15.0;
  private settleFrames = 4;

  private weatherIdx = 0;
  private phase: 'stabilizing' | 'warmup' | 'sampling' = 'stabilizing';
  private phaseFrames = 0;
  private phaseStartMs = 0;

  private frameTimesMs: number[] = [];
  private cpuTimesMs: number[] = [];
  private gpuTimesMs: number[] = [];
  private gpuPassAcc: Record<keyof GpuPassTimings, number[]> = {
    oceanGeometryMs: [],
    foamSimMs: [],
    oceanShadingMs: [],
    skyPassMs: [],
    otherPassesMs: [],
  };

  private results: WeatherBenchmarkResult[] = [];
  private lastReport: BenchmarkReport | null = null;

  private onProgressCb: ((p: BenchmarkProgress) => void) | null = null;
  private onCompleteCb: ((report: BenchmarkReport) => void) | null = null;
  private onCancelCb: (() => void) | null = null;

  constructor(host: BenchmarkHost) {
    this.host = host;
  }

  public get isRunning(): boolean {
    return this.running;
  }

  public get latestReport(): BenchmarkReport | null {
    return this.lastReport;
  }

  public setCallbacks(cbs: {
    onProgress?: (p: BenchmarkProgress) => void;
    onComplete?: (report: BenchmarkReport) => void;
    onCancel?: () => void;
  }): void {
    this.onProgressCb = cbs.onProgress ?? null;
    this.onCompleteCb = cbs.onComplete ?? null;
    this.onCancelCb = cbs.onCancel ?? null;
  }

  public start(options: BenchmarkOptions = {}): void {
    if (this.running) return;

    this.savedState = this.host.getCurrentStateSnapshot();
    this.weathers =
      options.weathers && options.weathers.length > 0
        ? [...options.weathers]
        : [...BENCHMARK_WEATHER_ORDER];
    this.warmupSec = Math.max(0.2, options.warmupSeconds ?? 3.0);
    this.sampleSec = Math.max(0.5, options.sampleSeconds ?? 15.0);
    this.settleFrames = Math.max(2, options.settleFrames ?? 4);

    this.results = [];
    this.weatherIdx = 0;
    this.running = true;

    this.host.lockForBenchmark(true);
    this.beginWeather(0, performance.now());
  }

  public cancel(): void {
    if (!this.running) return;
    this.running = false;
    this.host.lockForBenchmark(false);
    if (this.savedState) {
      this.host.restoreAfterBenchmark(this.savedState);
      this.savedState = null;
    }
    this.onCancelCb?.();
  }

  private beginWeather(idx: number, now: number): void {
    this.weatherIdx = idx;
    this.phase = 'stabilizing';
    this.phaseFrames = 0;
    this.phaseStartMs = now;
    this.frameTimesMs = [];
    this.cpuTimesMs = [];
    this.gpuTimesMs = [];
    this.gpuPassAcc = {
      oceanGeometryMs: [],
      foamSimMs: [],
      oceanShadingMs: [],
      skyPassMs: [],
      otherPassesMs: [],
    };
    this.host.prepareWeatherForBenchmark(this.weathers[idx]);
    this.emitProgress(now);
  }

  public onFrame(
    now: number,
    frameTimeMs: number,
    cpuTimeMs: number,
    gpuTimeMs: number | null,
    gpuPasses: GpuPassTimings
  ): void {
    if (!this.running) return;

    this.phaseFrames++;
    const elapsedSec = (now - this.phaseStartMs) * 0.001;

    if (this.phase === 'stabilizing') {
      if (this.phaseFrames >= this.settleFrames) {
        this.phase = 'warmup';
        this.phaseStartMs = now;
        this.phaseFrames = 0;
      }
      this.emitProgress(now);
      return;
    }

    if (this.phase === 'warmup') {
      if (elapsedSec >= this.warmupSec) {
        this.phase = 'sampling';
        this.phaseStartMs = now;
        this.phaseFrames = 0;
      }
      this.emitProgress(now);
      return;
    }

    // Sampling phase
    if (frameTimeMs > 0.05 && frameTimeMs < 10000) {
      this.frameTimesMs.push(frameTimeMs);
      this.cpuTimesMs.push(cpuTimeMs);
      if (gpuTimeMs !== null && Number.isFinite(gpuTimeMs) && gpuTimeMs > 0) {
        this.gpuTimesMs.push(gpuTimeMs);
        (Object.keys(this.gpuPassAcc) as Array<keyof GpuPassTimings>).forEach(
          (k) => {
            const v = gpuPasses[k];
            if (v !== null && Number.isFinite(v)) {
              this.gpuPassAcc[k].push(v);
            }
          }
        );
      }
    }

    this.emitProgress(now);

    if (elapsedSec >= this.sampleSec && this.frameTimesMs.length >= 2) {
      this.results.push(this.finalizeWeatherResult(elapsedSec));
      const nextIdx = this.weatherIdx + 1;
      if (nextIdx < this.weathers.length) {
        this.beginWeather(nextIdx, now);
      } else {
        this.finishBenchmark();
      }
    }
  }

  private finalizeWeatherResult(durationSeconds: number): WeatherBenchmarkResult {
    const weather = this.weathers[this.weatherIdx];
    const sorted = [...this.frameTimesMs].sort((a, b) => a - b);
    const n = sorted.length;
    const meanFrame = sorted.reduce((acc, v) => acc + v, 0) / Math.max(1, n);
    const meanCpu =
      this.cpuTimesMs.reduce((acc, v) => acc + v, 0) /
      Math.max(1, this.cpuTimesMs.length);

    // 1% Low FPS = 1000 / mean(slowest 1% of frame times)
    const slowCount = Math.max(1, Math.ceil(n * 0.01));
    const slowestSlice = sorted.slice(n - slowCount);
    const slowestMean =
      slowestSlice.reduce((acc, v) => acc + v, 0) / slowestSlice.length;

    const hasGpu = this.gpuTimesMs.length > 0;
    const sortedGpu = hasGpu ? [...this.gpuTimesMs].sort((a, b) => a - b) : [];
    const avgGpu = hasGpu
      ? sortedGpu.reduce((a, b) => a + b, 0) / sortedGpu.length
      : null;
    const p95Gpu = hasGpu ? percentile(sortedGpu, 95) : null;

    const avgPass = (arr: number[]): number | null =>
      arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

    const avgGpuPassesMs: GpuPassTimings | null = hasGpu
      ? {
          oceanGeometryMs: avgPass(this.gpuPassAcc.oceanGeometryMs),
          foamSimMs: avgPass(this.gpuPassAcc.foamSimMs),
          oceanShadingMs: avgPass(this.gpuPassAcc.oceanShadingMs),
          skyPassMs: avgPass(this.gpuPassAcc.skyPassMs),
          otherPassesMs: avgPass(this.gpuPassAcc.otherPassesMs),
        }
      : null;

    return {
      weather,
      sampleCount: n,
      durationSeconds: Number(durationSeconds.toFixed(2)),
      averageFps: Number((1000 / Math.max(0.01, meanFrame)).toFixed(2)),
      medianFrameTimeMs: Number(percentile(sorted, 50).toFixed(2)),
      p95FrameTimeMs: Number(percentile(sorted, 95).toFixed(2)),
      p99FrameTimeMs: Number(percentile(sorted, 99).toFixed(2)),
      onePercentLowFps: Number((1000 / Math.max(0.01, slowestMean)).toFixed(2)),
      onePercentLowMethod: ONE_PERCENT_LOW_METHOD,
      avgFrameTimeMs: Number(meanFrame.toFixed(2)),
      avgCpuFrameTimeMs: Number(meanCpu.toFixed(2)),
      gpuTimingAvailable: hasGpu,
      avgGpuFrameTimeMs: avgGpu !== null ? Number(avgGpu.toFixed(2)) : null,
      p95GpuFrameTimeMs: p95Gpu !== null ? Number(p95Gpu.toFixed(2)) : null,
      avgGpuPassesMs,
    };
  }

  private finishBenchmark(): void {
    const env = this.host.getEnvironmentMetadata();
    const avgAll =
      this.results.reduce((a, r) => a + r.averageFps, 0) /
      Math.max(1, this.results.length);
    let worst = this.results[0];
    let best = this.results[0];
    for (const r of this.results) {
      if (r.averageFps < worst.averageFps) worst = r;
      if (r.averageFps > best.averageFps) best = r;
    }

    const report: BenchmarkReport = {
      version: 'V4.1.1',
      timestampIso: new Date().toISOString(),
      environment: env,
      config: {
        warmupSeconds: this.warmupSec,
        sampleSeconds: this.sampleSec,
        cameraLocked: true,
        resolutionLocked: true,
        onePercentLowMethod: ONE_PERCENT_LOW_METHOD,
      },
      results: this.results,
      summary: {
        overallAverageFps: Number(avgAll.toFixed(2)),
        worstWeatherByAvgFps: worst.weather,
        bestWeatherByAvgFps: best.weather,
      },
    };

    this.lastReport = report;
    this.running = false;
    this.host.lockForBenchmark(false);
    if (this.savedState) {
      this.host.restoreAfterBenchmark(this.savedState);
      this.savedState = null;
    }

    this.onCompleteCb?.(report);
  }

  private emitProgress(now: number): void {
    if (!this.onProgressCb) return;
    const phaseDurationSec =
      this.phase === 'warmup'
        ? this.warmupSec
        : this.phase === 'sampling'
        ? this.sampleSec
        : 0.2;
    this.onProgressCb({
      running: this.running,
      currentIndex: this.weatherIdx,
      totalWeathers: this.weathers.length,
      currentWeather: this.weathers[this.weatherIdx],
      phase: this.phase,
      phaseElapsedSec: Math.max(0, (now - this.phaseStartMs) * 0.001),
      phaseDurationSec,
      collectedFrames: this.frameTimesMs.length,
    });
  }

  public static exportJson(report: BenchmarkReport): void {
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const ts = report.timestampIso.replace(/[:.]/g, '-');
    const a = document.createElement('a');
    a.href = url;
    a.download = `seawave_v4_1_1_benchmark_${ts}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
