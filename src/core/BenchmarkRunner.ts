import {
  OceanDebugView,
  QualitySetting,
  WeatherPresetName,
} from '../environment/EnvironmentState';
import {
  CompletedGpuFrame,
  GpuPassTimings,
  GpuQueryCounters,
  GpuQueryPhase,
} from './PerformanceMonitor';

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
  drainSeconds?: number;
  weathers?: WeatherPresetName[];
}

export interface WeatherGpuQueryStats {
  submitted: number;
  sampled: number;
  validGpu: number;
  dropped: number;
  disjoint: number;
  timedOut: number;
  pending: number;
  coverageRatio: number;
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
  p99GpuFrameTimeMs: number | null;
  avgGpuPassesMs: GpuPassTimings | null;
  gpuQueryStats: WeatherGpuQueryStats;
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
    coastGridLabel: string;
    activeRenderTargets: number;
    estimatedRtMemoryMB: number;
    estimatedCoastMemoryMB: number;
    fallbackReason: string | null;
    gpuTimingAvailable: boolean;
    gpuTimingStatus: string;
  };
  config: {
    warmupSeconds: number;
    sampleSeconds: number;
    drainSeconds: number;
    cameraLocked: boolean;
    resolutionLocked: boolean;
    onePercentLowMethod: string;
    averageFpsMethod: string;
    gpuAttributionMethod: string;
  };
  results: WeatherBenchmarkResult[];
  summary: {
    overallAverageFps: number;
    worstWeatherByAvgFps: WeatherPresetName;
    bestWeatherByAvgFps: WeatherPresetName;
    totalSampledFrames: number;
    totalValidGpuFrames: number;
    gpuCoverageRatio: number;
  };
}

export interface BenchmarkProgress {
  running: boolean;
  currentIndex: number;
  totalWeathers: number;
  currentWeather: WeatherPresetName;
  phase: 'stabilizing' | 'warmup' | 'sampling' | 'draining';
  phaseElapsedSec: number;
  phaseDurationSec: number;
  collectedFrames: number;
  validGpuFrames: number;
}

export interface SavedBenchmarkState {
  weather: WeatherPresetName;
  qualitySetting: QualitySetting;
  dynamicScale: number;
  interactive: boolean;
  paused: boolean;
  lightningEnabled: boolean;
  debugView: OceanDebugView;
  cameraSnapshot?: unknown;
  weatherSnapshot?: unknown;
}

export interface BenchmarkHost {
  getCurrentStateSnapshot(): SavedBenchmarkState;
  prepareWeatherForBenchmark(weather: WeatherPresetName): void;
  lockForBenchmark(locked: boolean): void;
  restoreAfterBenchmark(saved: SavedBenchmarkState): void;
  getEnvironmentMetadata(): BenchmarkReport['environment'];
  getGpuQueryCounters?(): GpuQueryCounters;
  getPendingGpuCountForRun?(runId: number): number;
}

interface WeatherAccumulator {
  weather: WeatherPresetName;
  presetIndex: number;
  durationSeconds: number;
  frameTimesMs: number[];
  cpuTimesMs: number[];
  gpuTimesMs: number[];
  seenGpuFrameIds: Set<number>;
  gpuPassAcc: Record<keyof GpuPassTimings, number[]>;
  submittedAtStart: number;
  droppedAtStart: number;
  disjointAtStart: number;
  timedOutAtStart: number;
  submittedFrames: number;
  finalCounters?: GpuQueryCounters;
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
const AVERAGE_FPS_METHOD = '1000 / mean(sampled frame times in ms)';
const GPU_ATTRIBUTION_METHOD =
  'Async EXT_disjoint_timer_query_webgl2 single-consumption queue attributed by submission (runId, presetIndex, weather, phase, frameId)';

/**
 * Deterministic Local Hardware Benchmark Runner (V4.2).
 * Tests Sunny -> Windy -> Rainy -> Storm -> Sunset -> Overcast sequentially with:
 * - Locked camera, internal resolution, quality tier, disabled debug/lightning
 * - Per-frame CPU & frame-interval accounting
 * - Single-consumption async GPU query attribution (handles 0-result frames, multi-frame polls,
 *   cross-weather delayed completion, duplicate frameIds, disjoint invalidation, and cancel/restart isolation)
 * - Finite drain period (default 2s) at the end of sampling before report finalization
 */
export class BenchmarkRunner {
  private readonly host: BenchmarkHost;

  private running = false;
  private runIdCounter = 0;
  private activeRunId = 0;
  private savedState: SavedBenchmarkState | null = null;

  private weathers: WeatherPresetName[] = [...BENCHMARK_WEATHER_ORDER];
  private warmupSec = 3.0;
  private sampleSec = 15.0;
  private settleFrames = 4;
  private drainSec = 2.0;

  private weatherIdx = 0;
  private phase: 'stabilizing' | 'warmup' | 'sampling' | 'draining' =
    'stabilizing';
  private phaseFrames = 0;
  private phaseStartMs = 0;

  private accumulators: WeatherAccumulator[] = [];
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

  public get currentRunId(): number {
    return this.activeRunId;
  }

  public get currentPresetIndex(): number {
    return this.running ? this.weatherIdx : -1;
  }

  public get currentWeather(): WeatherPresetName | 'none' {
    return this.running ? this.weathers[this.weatherIdx] : 'none';
  }

  public get currentPhase(): GpuQueryPhase {
    return this.running ? this.phase : 'idle';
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

  public start(
    options: BenchmarkOptions = {},
    now: number = performance.now()
  ): void {
    if (this.running) return;

    this.savedState = this.host.getCurrentStateSnapshot();
    this.weathers =
      options.weathers && options.weathers.length > 0
        ? [...options.weathers]
        : [...BENCHMARK_WEATHER_ORDER];
    this.warmupSec = Math.max(0.0, options.warmupSeconds ?? 3.0);
    this.sampleSec = Math.max(0.1, options.sampleSeconds ?? 15.0);
    this.settleFrames = Math.max(1, options.settleFrames ?? 4);
    this.drainSec = Math.max(0.0, options.drainSeconds ?? 2.0);

    this.runIdCounter++;
    this.activeRunId = this.runIdCounter;
    this.accumulators = [];
    this.weatherIdx = 0;
    this.running = true;

    this.host.lockForBenchmark(true);
    this.beginWeather(0, now);
  }

  public cancel(): void {
    if (!this.running) return;
    this.running = false;
    // Bump runId so any in-flight GPU queries from the cancelled run are ignored forever
    this.runIdCounter++;
    this.activeRunId = this.runIdCounter;
    this.host.lockForBenchmark(false);
    if (this.savedState) {
      this.host.restoreAfterBenchmark(this.savedState);
      this.savedState = null;
    }
    this.onCancelCb?.();
  }

  private getCountersSnapshot(): GpuQueryCounters {
    return (
      this.host.getGpuQueryCounters?.() ?? {
        submitted: 0,
        dropped: 0,
        disjoint: 0,
        timedOut: 0,
        pending: 0,
      }
    );
  }

  private beginWeather(idx: number, now: number): void {
    this.weatherIdx = idx;
    this.phase = 'stabilizing';
    this.phaseFrames = 0;
    this.phaseStartMs = now;
    const c = this.getCountersSnapshot();
    this.accumulators.push({
      weather: this.weathers[idx],
      presetIndex: idx,
      durationSeconds: 0,
      frameTimesMs: [],
      cpuTimesMs: [],
      gpuTimesMs: [],
      seenGpuFrameIds: new Set<number>(),
      gpuPassAcc: {
        oceanGeometryMs: [],
        coastSurfaceMs: [],
        coastFlowMs: [],
        foamSimMs: [],
        coastWetSprayMs: [],
        skyPassMs: [],
        oceanShadingMs: [],
        otherPassesMs: [],
      },
      submittedAtStart: c.submitted,
      droppedAtStart: c.dropped,
      disjointAtStart: c.disjoint,
      timedOutAtStart: c.timedOut,
      submittedFrames: 0,
    });
    this.host.prepareWeatherForBenchmark(this.weathers[idx]);
    this.emitProgress(now);
  }

  /**
   * Consumes newly completed async GPU frames and attributes each frame strictly to
   * the runId, presetIndex, weather, and sampling phase recorded at submission time.
   */
  public ingestCompletedGpuFrames(completedFrames: CompletedGpuFrame[]): void {
    if (!this.running || completedFrames.length === 0) return;

    for (const item of completedFrames) {
      const m = item.meta;
      if (m.runId !== this.activeRunId) continue;
      if (m.phase !== 'sampling') continue;
      if (m.presetIndex < 0 || m.presetIndex >= this.accumulators.length) {
        continue;
      }
      const acc = this.accumulators[m.presetIndex];
      if (!acc || acc.weather !== m.weather) continue;
      // Deduplicate by frameId so a frame is never counted twice
      if (acc.seenGpuFrameIds.has(m.frameId)) continue;
      if (!Number.isFinite(item.totalMs) || item.totalMs < 0) continue;

      acc.seenGpuFrameIds.add(m.frameId);
      acc.gpuTimesMs.push(item.totalMs);

      (Object.keys(acc.gpuPassAcc) as Array<keyof GpuPassTimings>).forEach(
        (k) => {
          const v = item.passes[k];
          if (v !== null && Number.isFinite(v)) {
            acc.gpuPassAcc[k].push(v);
          }
        }
      );
    }
  }

  public onFrame(
    now: number,
    frameTimeMs: number,
    cpuTimeMs: number,
    completedGpuFrames: CompletedGpuFrame[]
  ): void {
    if (!this.running) return;

    // First attribute any completed GPU queries that arrived this frame
    this.ingestCompletedGpuFrames(completedGpuFrames);

    this.phaseFrames++;
    const elapsedSec = Math.max(0, (now - this.phaseStartMs) * 0.001);
    const acc = this.accumulators[this.weatherIdx];

    if (this.phase === 'stabilizing') {
      if (this.phaseFrames >= this.settleFrames) {
        this.phase = this.warmupSec > 0 ? 'warmup' : 'sampling';
        this.phaseStartMs = now;
        this.phaseFrames = 0;
        if (this.phase === 'sampling') {
          const c = this.getCountersSnapshot();
          acc.submittedAtStart = c.submitted;
          acc.droppedAtStart = c.dropped;
          acc.disjointAtStart = c.disjoint;
          acc.timedOutAtStart = c.timedOut;
        }
      }
      this.emitProgress(now);
      return;
    }

    if (this.phase === 'warmup') {
      if (elapsedSec >= this.warmupSec) {
        this.phase = 'sampling';
        this.phaseStartMs = now;
        this.phaseFrames = 0;
        const c = this.getCountersSnapshot();
        acc.submittedAtStart = c.submitted;
        acc.droppedAtStart = c.dropped;
        acc.disjointAtStart = c.disjoint;
        acc.timedOutAtStart = c.timedOut;
      }
      this.emitProgress(now);
      return;
    }

    if (this.phase === 'sampling') {
      if (frameTimeMs > 0.05 && frameTimeMs < 10000) {
        acc.frameTimesMs.push(frameTimeMs);
        acc.cpuTimesMs.push(cpuTimeMs);
        acc.submittedFrames++;
      }

      this.emitProgress(now);

      if (elapsedSec >= this.sampleSec && acc.frameTimesMs.length >= 2) {
        acc.durationSeconds = elapsedSec;
        acc.finalCounters = this.getCountersSnapshot();

        const nextIdx = this.weatherIdx + 1;
        if (nextIdx < this.weathers.length) {
          this.beginWeather(nextIdx, now);
        } else {
          const pendingForRun =
            this.host.getPendingGpuCountForRun?.(this.activeRunId) ?? 0;
          if (this.drainSec > 0 && pendingForRun > 0) {
            this.phase = 'draining';
            this.phaseStartMs = now;
            this.phaseFrames = 0;
            this.emitProgress(now);
          } else {
            this.finishBenchmark();
          }
        }
      }
      return;
    }

    // Draining phase: wait up to drainSec for late GPU queries to finish
    if (this.phase === 'draining') {
      const pendingForRun =
        this.host.getPendingGpuCountForRun?.(this.activeRunId) ?? 0;
      this.emitProgress(now);
      if (pendingForRun === 0 || elapsedSec >= this.drainSec) {
        this.finishBenchmark();
      }
    }
  }

  private finalizeWeatherResult(acc: WeatherAccumulator): WeatherBenchmarkResult {
    const sorted = [...acc.frameTimesMs].sort((a, b) => a - b);
    const n = sorted.length;
    const meanFrame = sorted.reduce((a, v) => a + v, 0) / Math.max(1, n);
    const meanCpu =
      acc.cpuTimesMs.reduce((a, v) => a + v, 0) /
      Math.max(1, acc.cpuTimesMs.length);

    // 1% Low FPS = 1000 / mean(slowest 1% of sampled frame times, min 1 frame)
    const slowCount = Math.max(1, Math.ceil(n * 0.01));
    const slowestSlice = sorted.slice(n - slowCount);
    const slowestMean =
      slowestSlice.reduce((a, v) => a + v, 0) / slowestSlice.length;

    const validGpu = acc.gpuTimesMs.length;
    const hasGpu = validGpu > 0;
    const sortedGpu = hasGpu ? [...acc.gpuTimesMs].sort((a, b) => a - b) : [];
    const avgGpu = hasGpu
      ? sortedGpu.reduce((a, b) => a + b, 0) / sortedGpu.length
      : null;
    const p95Gpu = hasGpu ? percentile(sortedGpu, 95) : null;
    const p99Gpu = hasGpu ? percentile(sortedGpu, 99) : null;

    const avgPass = (arr: number[]): number | null =>
      arr.length > 0
        ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3))
        : null;

    const avgGpuPassesMs: GpuPassTimings | null = hasGpu
      ? {
          oceanGeometryMs: avgPass(acc.gpuPassAcc.oceanGeometryMs),
          coastSurfaceMs: avgPass(acc.gpuPassAcc.coastSurfaceMs),
          coastFlowMs: avgPass(acc.gpuPassAcc.coastFlowMs),
          foamSimMs: avgPass(acc.gpuPassAcc.foamSimMs),
          coastWetSprayMs: avgPass(acc.gpuPassAcc.coastWetSprayMs),
          skyPassMs: avgPass(acc.gpuPassAcc.skyPassMs),
          oceanShadingMs: avgPass(acc.gpuPassAcc.oceanShadingMs),
          otherPassesMs: avgPass(acc.gpuPassAcc.otherPassesMs),
        }
      : null;

    const endC = acc.finalCounters ?? this.getCountersSnapshot();
    const submittedDelta = Math.max(0, endC.submitted - acc.submittedAtStart);
    const droppedDelta = Math.max(0, endC.dropped - acc.droppedAtStart);
    const disjointDelta = Math.max(0, endC.disjoint - acc.disjointAtStart);
    const timedOutDelta = Math.max(0, endC.timedOut - acc.timedOutAtStart);
    const pendingNow = Math.max(
      0,
      submittedDelta - validGpu - droppedDelta
    );

    const coverageRatio =
      n > 0 ? Number((validGpu / n).toFixed(4)) : 0;

    return {
      weather: acc.weather,
      sampleCount: n,
      durationSeconds: Number(acc.durationSeconds.toFixed(2)),
      averageFps: Number((1000 / Math.max(0.01, meanFrame)).toFixed(2)),
      medianFrameTimeMs: Number(percentile(sorted, 50).toFixed(2)),
      p95FrameTimeMs: Number(percentile(sorted, 95).toFixed(2)),
      p99FrameTimeMs: Number(percentile(sorted, 99).toFixed(2)),
      onePercentLowFps: Number(
        (1000 / Math.max(0.01, slowestMean)).toFixed(2)
      ),
      onePercentLowMethod: ONE_PERCENT_LOW_METHOD,
      avgFrameTimeMs: Number(meanFrame.toFixed(2)),
      avgCpuFrameTimeMs: Number(meanCpu.toFixed(2)),
      gpuTimingAvailable: hasGpu,
      avgGpuFrameTimeMs: avgGpu !== null ? Number(avgGpu.toFixed(3)) : null,
      p95GpuFrameTimeMs: p95Gpu !== null ? Number(p95Gpu.toFixed(3)) : null,
      p99GpuFrameTimeMs: p99Gpu !== null ? Number(p99Gpu.toFixed(3)) : null,
      avgGpuPassesMs,
      gpuQueryStats: {
        submitted: submittedDelta,
        sampled: n,
        validGpu,
        dropped: droppedDelta,
        disjoint: disjointDelta,
        timedOut: timedOutDelta,
        pending: pendingNow,
        coverageRatio,
      },
    };
  }

  private finishBenchmark(): void {
    const env = this.host.getEnvironmentMetadata();
    const results = this.accumulators.map((acc) =>
      this.finalizeWeatherResult(acc)
    );

    const avgAll =
      results.reduce((a, r) => a + r.averageFps, 0) /
      Math.max(1, results.length);
    let worst = results[0];
    let best = results[0];
    let totalSampled = 0;
    let totalValidGpu = 0;
    for (const r of results) {
      if (r.averageFps < worst.averageFps) worst = r;
      if (r.averageFps > best.averageFps) best = r;
      totalSampled += r.sampleCount;
      totalValidGpu += r.gpuQueryStats.validGpu;
    }

    const report: BenchmarkReport = {
      version: 'V4.8.0-preview',
      timestampIso: new Date().toISOString(),
      environment: env,
      config: {
        warmupSeconds: this.warmupSec,
        sampleSeconds: this.sampleSec,
        drainSeconds: this.drainSec,
        cameraLocked: true,
        resolutionLocked: true,
        onePercentLowMethod: ONE_PERCENT_LOW_METHOD,
        averageFpsMethod: AVERAGE_FPS_METHOD,
        gpuAttributionMethod: GPU_ATTRIBUTION_METHOD,
      },
      results,
      summary: {
        overallAverageFps: Number(avgAll.toFixed(2)),
        worstWeatherByAvgFps: worst.weather,
        bestWeatherByAvgFps: best.weather,
        totalSampledFrames: totalSampled,
        totalValidGpuFrames: totalValidGpu,
        gpuCoverageRatio:
          totalSampled > 0
            ? Number((totalValidGpu / totalSampled).toFixed(4))
            : 0,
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
    const acc = this.accumulators[this.weatherIdx];
    const phaseDurationSec =
      this.phase === 'warmup'
        ? this.warmupSec
        : this.phase === 'sampling'
        ? this.sampleSec
        : this.phase === 'draining'
        ? this.drainSec
        : 0.2;
    this.onProgressCb({
      running: this.running,
      currentIndex: this.weatherIdx,
      totalWeathers: this.weathers.length,
      currentWeather: this.weathers[this.weatherIdx],
      phase: this.phase,
      phaseElapsedSec: Math.max(0, (now - this.phaseStartMs) * 0.001),
      phaseDurationSec,
      collectedFrames: acc ? acc.frameTimesMs.length : 0,
      validGpuFrames: acc ? acc.gpuTimesMs.length : 0,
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
    a.download = `seawave_v4_5_1_benchmark_${ts}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
