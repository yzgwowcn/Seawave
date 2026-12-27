import { OceanBackground } from '../OceanBackground';
import {
  BenchmarkProgress,
  BenchmarkReport,
  BenchmarkRunner,
} from '../core/BenchmarkRunner';
import { WEATHER_PRESETS } from '../environment/WeatherPresets';

/**
 * Toggleable glassmorphic Performance HUD (F key) + Local Hardware Benchmark Overlay & JSON Exporter (B key).
 * Displays all real-time metrics requested in V4.1.1:
 * FPS, Frame Time, CPU Frame Time, Async GPU Frame Time & Pass Breakdown (or GPU Timing Unavailable),
 * Internal Render Resolution, DPR, Quality Preset, Draw Calls, Triangle Count,
 * Foam Sim Resolution, Active Render Targets, Estimated RT Memory, WebGL Renderer.
 */
export class PerformanceHud {
  private readonly ocean: OceanBackground;
  private readonly hudEl: HTMLElement;
  private readonly hudBodyEl: HTMLElement;
  private readonly benchEl: HTMLElement;
  private readonly reportEl: HTMLElement;

  private expanded = false;
  private visible = false;
  private updateTimerId: number;
  private latestReport: BenchmarkReport | null = null;

  constructor(root: HTMLElement, ocean: OceanBackground) {
    this.ocean = ocean;

    // 1. Performance HUD Panel (top-left below status pill)
    this.hudEl = document.createElement('div');
    this.hudEl.className = 'sw-perf-hud is-hidden';

    const header = document.createElement('div');
    header.className = 'sw-perf-header';
    header.innerHTML =
      '<span>PERFORMANCE HUD · V4.8.0-preview</span><span class="sw-perf-hint">F 隐藏 · B 跑分</span>';

    if (ocean.experience.quality.budget.mobile) {
      this.hudEl.classList.add('sw-mobile-hud');
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.textContent = '详情';
      toggle.onclick = () => {
        this.expanded = !this.expanded;
        toggle.textContent = this.expanded ? '精简' : '详情';
        this.refreshHud();
      };
      header.querySelector('.sw-perf-hint')!.replaceWith(toggle);
    }

    this.hudBodyEl = document.createElement('div');
    this.hudBodyEl.className = 'sw-perf-grid';

    this.hudEl.append(header, this.hudBodyEl);

    // 2. Benchmark Live Progress Banner
    this.benchEl = document.createElement('div');
    this.benchEl.className = 'sw-bench-banner is-hidden';

    // 3. Benchmark Results Modal with JSON Export
    this.reportEl = document.createElement('div');
    this.reportEl.className = 'sw-bench-modal is-hidden';

    root.append(this.hudEl, this.benchEl, this.reportEl);

    this.ocean.experience.benchmark.setCallbacks({
      onProgress: (p) => this.renderBenchmarkProgress(p),
      onComplete: (report) => this.renderBenchmarkReport(report),
      onCancel: () => {
        this.benchEl.classList.add('is-hidden');
      },
    });

    this.updateTimerId = window.setInterval(() => {
      if (this.visible) {
        this.refreshHud();
      }
    }, 250);
  }

  public get isVisible(): boolean {
    return this.visible;
  }

  public setVisible(show: boolean): void {
    this.visible = show;
    this.hudEl.classList.toggle('is-hidden', !show);
    if (show) {
      this.refreshHud();
    }
  }

  public toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  public startBenchmark(): void {
    this.reportEl.classList.add('is-hidden');
    this.setVisible(true);
    this.ocean.startBenchmark({ warmupSeconds: 3.0, sampleSeconds: 15.0 });
  }

  public cancelBenchmark(): void {
    if (this.ocean.experience.benchmark.isRunning) {
      this.ocean.cancelBenchmark();
    }
  }

  private refreshHud(): void {
    const s = this.ocean.getPerformanceSnapshot();
    const e = this.ocean.experience;
    const b = e.quality.budget;
    if (!this.expanded && e.quality.mobileAuto && !e.benchmark.isRunning) {
      const label = b.background ? '背景' : b.fixed ? '固定' : '自动';
      const {width, height} = e.renderer.canvas;
      const p95 = b.p95;
      const rows = [
        [label + ' · ' + b.mode.name, s.fps.toFixed(1) + ' / ' + b.fps + ' FPS'],
        ['场景 → 输出', s.internalWidth + '×' + s.internalHeight + ' → ' + width + '×' + height],
        ['近期帧间隔 P95', p95 !== null ? p95.toFixed(1) + ' ms' : '采样中'],
        ['首帧提交 · 降档', (e.firstSubmitMs ? (e.firstSubmitMs / 1000).toFixed(2) + ' s' : '准备中') + ' · ' + b.reductions + ' 次']
      ];
      this.hudBodyEl.innerHTML = rows.map(([key, value]) =>
        '<div class="sw-perf-row"><span>' + key + '</span><b>' + value + '</b></div>'
      ).join('');
      return;
    }
    const fmtMs = (v: number | null) =>
      v === null ? '—' : `${v.toFixed(2)} ms`;

    const gpuLine = s.gpuTimingAvailable
      ? s.gpuFrameTimeMs !== null
        ? `${s.gpuFrameTimeMs.toFixed(2)} ms (Async)`
        : 'Sampling...'
      : 'GPU Timing Unavailable';

    const fallbackRow = s.fallbackReason
      ? `<div class="sw-perf-row"><span>Hardware Fallback</span><b class="sw-perf-muted">${this.escapeHtml(s.fallbackReason)}</b></div>`
      : '';

    const passSection = s.gpuTimingAvailable
      ? `
        <div class="sw-perf-divider">GPU PASSES (EXT_disjoint_timer_query_webgl2)</div>
        <div class="sw-perf-row"><span>Ocean Spectrum (FFT)</span><b>${fmtMs(s.gpuPasses.oceanGeometryMs)}</b></div>
        <div class="sw-perf-row"><span>Coast Surface Pass</span><b>${fmtMs(s.gpuPasses.coastSurfaceMs)}</b></div>
        <div class="sw-perf-row"><span>Coast Flow/Impact</span><b>${fmtMs(s.gpuPasses.coastFlowMs)}</b></div>
        <div class="sw-perf-row"><span>Global Foam Sim</span><b>${fmtMs(s.gpuPasses.foamSimMs)}</b></div>
        <div class="sw-perf-row"><span>Coast Foam/Wetness</span><b>${fmtMs(s.gpuPasses.coastWetSprayMs)}</b></div>
        <div class="sw-perf-row"><span>Sky & Clouds Pass</span><b>${fmtMs(s.gpuPasses.skyPassMs)}</b></div>
        <div class="sw-perf-row"><span>Ocean Shading Pass</span><b>${fmtMs(s.gpuPasses.oceanShadingMs)}</b></div>
        <div class="sw-perf-row"><span>Rocks/Post/Other</span><b>${fmtMs(s.gpuPasses.otherPassesMs)}</b></div>
      `
      : `
        <div class="sw-perf-divider">GPU PASS TIMING</div>
        <div class="sw-perf-row"><span>Status</span><b class="sw-perf-muted">GPU Timing Unavailable</b></div>
      `;

    this.hudBodyEl.innerHTML = `
      <div class="sw-perf-row"><span>FPS</span><b>${s.fps.toFixed(1)} FPS</b></div>
      <div class="sw-perf-row"><span>Frame Time</span><b>${s.frameTimeMs.toFixed(2)} ms</b></div>
      <div class="sw-perf-row"><span>CPU Frame Time</span><b>${s.cpuFrameTimeMs.toFixed(2)} ms</b></div>
      <div class="sw-perf-row"><span>GPU Frame Time</span><b class="${s.gpuTimingAvailable ? '' : 'sw-perf-muted'}">${gpuLine}</b></div>
      <div class="sw-perf-divider">RENDER PIPELINE (ESTIMATED RESOURCES)</div>
      <div class="sw-perf-row"><span>输出分辨率</span><b>${this.ocean.experience.renderer.canvas.width} × ${this.ocean.experience.renderer.canvas.height}</b></div>
      <div class="sw-perf-row"><span>场景渲染</span><b>${s.internalWidth} × ${s.internalHeight}</b></div>
      <div class="sw-perf-row"><span>Device Pixel Ratio</span><b>${s.nativeDpr.toFixed(2)} (eff ${s.effectiveDpr.toFixed(2)})</b></div>
      <div class="sw-perf-row"><span>Quality Preset</span><b>${s.qualityPreset}</b></div>
      <div class="sw-perf-row"><span>Draw Calls</span><b>${s.drawCalls}</b></div>
      <div class="sw-perf-row"><span>Triangle Count</span><b>${s.triangleCount.toLocaleString()}</b></div>
      <div class="sw-perf-row"><span>Global Foam Grid</span><b>${s.foamSimResolution}² (${s.foamCmPerTexel.toFixed(1)} cm/px)</b></div>
      <div class="sw-perf-row"><span>Coast SDF/Sim Grid</span><b>${this.escapeHtml(s.coastGridLabel)}</b></div>
      <div class="sw-perf-row"><span>Active Render Targets</span><b>${s.activeRenderTargets}</b></div>
      <div class="sw-perf-row"><span>Est. Total / Coast Mem</span><b>${s.estimatedRtMemoryMB.toFixed(1)} / ${s.estimatedCoastMemoryMB.toFixed(1)} MiB</b></div>
      ${fallbackRow}
      ${passSection}
      <div class="sw-perf-divider">WEBGL RENDERER</div>
      <div class="sw-perf-renderer">${this.escapeHtml(s.webglRenderer)}</div>
    `;
  }

  private renderBenchmarkProgress(p: BenchmarkProgress): void {
    this.benchEl.classList.remove('is-hidden');
    const meta = WEATHER_PRESETS[p.currentWeather];
    const pct = Math.min(
      100,
      Math.round((p.phaseElapsedSec / Math.max(0.01, p.phaseDurationSec)) * 100)
    );
    const phaseLabel =
      p.phase === 'stabilizing'
        ? 'Stabilizing Weather'
        : p.phase === 'warmup'
        ? `Warmup (${p.phaseElapsedSec.toFixed(1)}s / ${p.phaseDurationSec.toFixed(0)}s)`
        : p.phase === 'draining'
        ? `Draining GPU Queries (${p.phaseElapsedSec.toFixed(1)}s / ${p.phaseDurationSec.toFixed(0)}s)`
        : `Sampling (${p.phaseElapsedSec.toFixed(1)}s / ${p.phaseDurationSec.toFixed(0)}s · ${p.collectedFrames} frames · ${p.validGpuFrames} GPU)`;

    this.benchEl.innerHTML = `
      <div class="sw-bench-head">
        <span>BENCHMARK [${p.currentIndex + 1}/${p.totalWeathers}] · ${meta.englishLabel} (${meta.label})</span>
        <button type="button" class="sw-bench-cancel" id="sw-bench-cancel-btn">Cancel (Esc)</button>
      </div>
      <div class="sw-bench-sub">${phaseLabel} · Fixed Camera & Resolution</div>
      <div class="sw-bench-bar"><div class="sw-bench-fill" style="width:${pct}%"></div></div>
    `;
    const cancelBtn = this.benchEl.querySelector('#sw-bench-cancel-btn');
    cancelBtn?.addEventListener('click', () => this.cancelBenchmark());
  }

  private renderBenchmarkReport(report: BenchmarkReport): void {
    this.latestReport = report;
    this.benchEl.classList.add('is-hidden');
    this.reportEl.classList.remove('is-hidden');

    const rows = report.results
      .map(
        (r) => `
      <tr>
        <td>${WEATHER_PRESETS[r.weather].englishLabel}</td>
        <td>${r.averageFps.toFixed(1)}</td>
        <td>${r.onePercentLowFps.toFixed(1)}</td>
        <td>${r.medianFrameTimeMs.toFixed(2)} ms</td>
        <td>${r.p95FrameTimeMs.toFixed(2)} ms</td>
        <td>${r.p99FrameTimeMs.toFixed(2)} ms</td>
        <td>${r.avgGpuFrameTimeMs !== null ? `${r.avgGpuFrameTimeMs.toFixed(2)} ms (${Math.round(r.gpuQueryStats.coverageRatio * 100)}%)` : 'N/A'}</td>
      </tr>`
      )
      .join('');

    this.reportEl.innerHTML = `
      <div class="sw-bench-card">
        <div class="sw-bench-card-head">
          <div>
            <h3>Seawave V4.8.0-preview Local Benchmark Results</h3>
            <p class="sw-bench-meta">
              ${this.escapeHtml(report.environment.webglRenderer)} ·
              ${report.environment.internalResolution} ·
              ${report.environment.qualityPreset} ·
              Overall Avg: <b>${report.summary.overallAverageFps.toFixed(1)} FPS</b>
            </p>
          </div>
          <div class="sw-bench-actions">
            <button type="button" class="sw-icon-btn is-active" id="sw-bench-export-btn">导出 JSON</button>
            <button type="button" class="sw-icon-btn" id="sw-bench-close-btn">关闭</button>
          </div>
        </div>
        <table class="sw-bench-table">
          <thead>
            <tr>
              <th>Weather</th>
              <th>Avg FPS</th>
              <th>1% Low FPS</th>
              <th>Median</th>
              <th>P95</th>
              <th>P99</th>
              <th>GPU Avg (Cov)</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="sw-bench-footnote">
          1% Low FPS method: ${report.config.onePercentLowMethod} ·
          Warmup ${report.config.warmupSeconds}s / Sample ${report.config.sampleSeconds}s per weather ·
          GPU Coverage: ${Math.round(report.summary.gpuCoverageRatio * 100)}% ·
          GPU Timing: ${report.environment.gpuTimingStatus}
        </div>
      </div>
    `;

    this.reportEl
      .querySelector('#sw-bench-export-btn')
      ?.addEventListener('click', () => {
        if (this.latestReport) {
          BenchmarkRunner.exportJson(this.latestReport);
        }
      });
    this.reportEl
      .querySelector('#sw-bench-close-btn')
      ?.addEventListener('click', () => {
        this.reportEl.classList.add('is-hidden');
      });
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  public dispose(): void {
    window.clearInterval(this.updateTimerId);
    this.hudEl.remove();
    this.benchEl.remove();
    this.reportEl.remove();
  }
}
