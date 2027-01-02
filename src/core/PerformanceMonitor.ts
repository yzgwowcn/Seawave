import * as THREE from 'three';

export type GpuPassName =
  | 'oceanGeometry'
  | 'coastSurface'
  | 'coastFlow'
  | 'foamSim'
  | 'coastWetSpray'
  | 'skyPass'
  | 'oceanShading'
  | 'otherPasses';

export interface GpuPassTimings {
  oceanGeometryMs: number | null;
  coastSurfaceMs: number | null;
  coastFlowMs: number | null;
  foamSimMs: number | null;
  coastWetSprayMs: number | null;
  skyPassMs: number | null;
  oceanShadingMs: number | null;
  otherPassesMs: number | null;
}

export type GpuQueryPhase =
  | 'idle'
  | 'stabilizing'
  | 'warmup'
  | 'sampling'
  | 'draining';

export interface GpuQueryMeta {
  runId: number;
  presetIndex: number;
  weather: string;
  phase: GpuQueryPhase;
  frameId: number;
  submitTime: number;
}

export interface CompletedGpuFrame {
  meta: GpuQueryMeta;
  totalMs: number;
  passes: GpuPassTimings;
}

export interface GpuQueryCounters {
  submitted: number;
  dropped: number;
  disjoint: number;
  timedOut: number;
  pending: number;
}

export interface CoastMemoryEstimate {
  renderTargets: number;
  rtBytes: number;
  staticTextureBytes: number;
  coastGridLabel: string;
  fallbackReason: string | null;
}

export interface PerformanceSnapshot {
  fps: number;
  frameTimeMs: number;
  cpuFrameTimeMs: number;
  gpuTimingAvailable: boolean;
  gpuTimingStatus: string;
  gpuFrameTimeMs: number | null;
  gpuPasses: GpuPassTimings;
  gpuQueryCounters: GpuQueryCounters;
  internalWidth: number;
  internalHeight: number;
  nativeDpr: number;
  effectiveDpr: number;
  qualityPreset: string;
  drawCalls: number;
  triangleCount: number;
  foamSimResolution: number;
  foamCmPerTexel: number;
  coastGridLabel: string;
  activeRenderTargets: number;
  estimatedRtMemoryMB: number;
  estimatedCoastMemoryMB: number;
  fallbackReason: string | null;
  webglRenderer: string;
}

export interface DisjointTimerQueryWebGL2 {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

/**
 * Minimal WebGL2 subset required by PerformanceMonitor so it can be unit-tested
 * deterministically with a mock query queue in Node without a browser context.
 */
export interface TimerQueryGL {
  QUERY_RESULT_AVAILABLE: number;
  QUERY_RESULT: number;
  RENDERER: number;
  getExtension(name: string): unknown;
  getParameter(pname: number): unknown;
  createQuery(): WebGLQuery | null;
  deleteQuery(query: WebGLQuery | null): void;
  beginQuery(target: number, query: WebGLQuery): void;
  endQuery(target: number): void;
  getQueryParameter(query: WebGLQuery, pname: number): unknown;
}

interface FrameQueryBundle {
  meta: GpuQueryMeta;
  items: Array<{ pass: GpuPassName; query: WebGLQuery }>;
}

export function createNullPassTimings(): GpuPassTimings {
  return {
    oceanGeometryMs: null,
    coastSurfaceMs: null,
    coastFlowMs: null,
    foamSimMs: null,
    coastWetSprayMs: null,
    skyPassMs: null,
    oceanShadingMs: null,
    otherPassesMs: null,
  };
}

/**
 * Non-blocking real-time CPU + async WebGL2 GPU performance profiler (V4.2).
 * - Uses EXT_disjoint_timer_query_webgl2 with deferred polling (never calls gl.finish()).
 * - Supports exclusive nested pass switching (push/resume parent pass around mesh hooks)
 *   so rocks, transparent particles, and post-processing are never lost from `otherPasses`.
 * - Tags every submitted frame bundle with (runId, presetIndex, weather, phase, frameId, submitTime)
 *   and exposes a single-consumption completion queue so BenchmarkRunner accounts for each
 *   completed GPU frame exactly once under its true submission weather/phase.
 */
export class PerformanceMonitor {
  private readonly gl: TimerQueryGL;
  private timerExt: DisjointTimerQueryWebGL2 | null;
  private readonly queryPool: WebGLQuery[] = [];
  private readonly pendingFrames: FrameQueryBundle[] = [];
  private readonly completedQueue: CompletedGpuFrame[] = [];
  private readonly passStack: GpuPassName[] = [];

  private currentFrameBundle: FrameQueryBundle | null = null;
  private activePass: GpuPassName | null = null;
  private activeQuery: WebGLQuery | null = null;
  private queryActiveOnGl = false;

  public get gpuTimingSupported() { return !!this.timerExt; }
  public webglRenderer = 'Unavailable (Browser Masked)';

  private readonly maxPendingFrames: number;
  private readonly queryTimeoutMs: number;

  private submittedCount = 0;
  private droppedCount = 0;
  private disjointCount = 0;
  private timedOutCount = 0;

  private smoothedFrameTimeMs = 16.67;
  private smoothedCpuMs = 4.0;
  private smoothedGpuMs: number | null = null;
  private smoothedPasses: GpuPassTimings = createNullPassTimings();

  private lastFrameTimestamp = 0;
  private lastRawFrameTimeMs = 16.67;
  private lastRawCpuMs = 0;
  private lastCompletedGpuMs: number | null = null;
  private lastCompletedPasses: GpuPassTimings = createNullPassTimings();

  constructor(
    gl: TimerQueryGL,
    options?: { maxPendingFrames?: number; queryTimeoutMs?: number }
  ) {
    this.gl = gl;
    this.maxPendingFrames = Math.max(2, options?.maxPendingFrames ?? 12);
    this.queryTimeoutMs = Math.max(200, options?.queryTimeoutMs ?? 2000);

    const ext = gl.getExtension(
      'EXT_disjoint_timer_query_webgl2'
    ) as DisjointTimerQueryWebGL2 | null;
    this.timerExt = ext;

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info') as {
      UNMASKED_RENDERER_WEBGL: number;
    } | null;
    if (debugInfo) {
      const unmasked = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      if (unmasked) {
        this.webglRenderer = String(unmasked);
      }
    } else {
      const fallback = gl.getParameter(gl.RENDERER);
      if (fallback) {
        this.webglRenderer = String(fallback);
      }
    }
  }

  public get lastFrameTimeMs(): number {
    return this.lastRawFrameTimeMs;
  }

  public get lastCpuFrameTimeMs(): number {
    return this.lastRawCpuMs;
  }

  public get lastGpuFrameTimeMs(): number | null {
    return this.lastCompletedGpuMs;
  }

  public get lastGpuPassTimings(): GpuPassTimings {
    return { ...this.lastCompletedPasses };
  }

  public get pendingCount(): number {
    return this.pendingFrames.length;
  }

  public getPendingCountForRun(runId: number): number {
    let count = 0;
    for (const b of this.pendingFrames) {
      if (b.meta.runId === runId) count++;
    }
    return count;
  }

  public getQueryCounters(): GpuQueryCounters {
    return {
      submitted: this.submittedCount,
      dropped: this.droppedCount,
      disjoint: this.disjointCount,
      timedOut: this.timedOutCount,
      pending: this.pendingFrames.length,
    };
  }

  public resetCounters(): void {
    this.submittedCount = 0;
    this.droppedCount = 0;
    this.disjointCount = 0;
    this.timedOutCount = 0;
  }

  private wholeFrame = false;
  public beginFrame(
    now: number,
    meta?: Partial<GpuQueryMeta>,
    timing: 'passes' | 'sample' | 'off' = 'passes'
  ): void {
    if (this.lastFrameTimestamp > 0) {
      const dtMs = Math.max(0.1, now - this.lastFrameTimestamp);
      this.lastRawFrameTimeMs = dtMs;
      // Only smooth non-paused reasonable deltas (<500ms)
      if (dtMs < 500) {
        this.smoothedFrameTimeMs = this.smoothedFrameTimeMs * 0.88 + dtMs * 0.12;
      }
    }
    this.lastFrameTimestamp = now;
    this.passStack.length = 0;
    this.wholeFrame = timing === 'sample';
    // A delayed result must only count once towards the mobile budget.
    if (timing !== 'passes') this.lastCompletedGpuMs = null;

    if (this.timerExt) {
      this.pollCompletedGpuQueries(now);
      if (timing === 'off' || (this.wholeFrame && (meta?.frameId ?? 0) % 8 !== 0)) return;
      // A drain must retire existing submissions without extending the queue.
      if (meta?.phase === 'draining') return;
      if (this.pendingFrames.length < this.maxPendingFrames) {
        const fullMeta: GpuQueryMeta = {
          runId: meta?.runId ?? 0,
          presetIndex: meta?.presetIndex ?? -1,
          weather: meta?.weather ?? 'unknown',
          phase: meta?.phase ?? 'idle',
          frameId: meta?.frameId ?? 0,
          submitTime: meta?.submitTime ?? now,
        };
        this.currentFrameBundle = { meta: fullMeta, items: [] };
        if (this.wholeFrame) this.startGpuPassInternal('otherPasses');
      } else {
        this.currentFrameBundle = null;
        this.droppedCount++;
      }
    }
  }

  public endFrame(cpuDurationMs: number): void {
    this.endActiveGpuPassInternal();
    this.passStack.length = 0;
    this.lastRawCpuMs = cpuDurationMs;
    this.smoothedCpuMs = this.smoothedCpuMs * 0.88 + cpuDurationMs * 0.12;

    if (this.currentFrameBundle) {
      if (this.currentFrameBundle.items.length > 0) {
        this.pendingFrames.push(this.currentFrameBundle);
        this.submittedCount++;
      }
      this.currentFrameBundle = null;
    }
  }

  /**
   * Begins an exclusive GPU pass. If another pass is currently active (e.g. `otherPasses`
   * wrapping EffectComposer while a mesh hook enters `skyPass` or `oceanShading`), the
   * outer pass is closed and pushed onto a stack so it resumes automatically on `endGpuPass`.
   */
  public beginGpuPass(pass: GpuPassName): void {
    if (this.wholeFrame || !this.timerExt || !this.currentFrameBundle) return;
    if (this.queryActiveOnGl && this.activePass) {
      this.passStack.push(this.activePass);
      this.endActiveGpuPassInternal();
    }
    this.startGpuPassInternal(pass);
  }

  public endGpuPass(pass?: GpuPassName): void {
    if (this.wholeFrame || !this.timerExt || !this.currentFrameBundle) return;
    if (this.queryActiveOnGl) {
      if (pass && this.activePass !== pass) {
        // Handle out-of-order close defensively without losing outer stack
        const idx = this.passStack.lastIndexOf(pass);
        if (idx >= 0) {
          this.passStack.splice(idx, 1);
        }
        return;
      }
      this.endActiveGpuPassInternal();
    }
    if (this.passStack.length > 0) {
      const parentPass = this.passStack.pop()!;
      this.startGpuPassInternal(parentPass);
    }
  }

  private startGpuPassInternal(pass: GpuPassName): void {
    if (!this.timerExt || !this.currentFrameBundle) return;
    const q = this.acquireQuery();
    if (!q) {
      this.droppedCount++;
      return;
    }
    try {
      this.gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, q);
      this.activePass = pass;
      this.activeQuery = q;
      this.queryActiveOnGl = true;
    } catch {
      this.droppedCount++;
      this.releaseQuery(q);
    }
  }

  private endActiveGpuPassInternal(): void {
    if (
      !this.timerExt ||
      !this.queryActiveOnGl ||
      !this.activeQuery ||
      !this.activePass
    ) {
      return;
    }
    try {
      this.gl.endQuery(this.timerExt.TIME_ELAPSED_EXT);
      if (this.currentFrameBundle) {
        this.currentFrameBundle.items.push({
          pass: this.activePass,
          query: this.activeQuery,
        });
      } else {
        this.releaseQuery(this.activeQuery);
      }
    } catch {
      this.droppedCount++;
      this.releaseQuery(this.activeQuery);
    }
    this.activePass = null;
    this.activeQuery = null;
    this.queryActiveOnGl = false;
  }

  private acquireQuery(): WebGLQuery | null {
    if (this.queryPool.length > 0) {
      return this.queryPool.pop()!;
    }
    return this.gl.createQuery();
  }

  private releaseQuery(q: WebGLQuery): void {
    if (this.queryPool.length < 96) {
      this.queryPool.push(q);
    } else {
      this.gl.deleteQuery(q);
    }
  }

  /**
   * Non-blocking poll of pending async GPU queries.
   * Can also be invoked during benchmark drain without submitting a new frame.
   */
  public pollCompletedGpuQueries(now: number = performance.now()): void {
    if (!this.timerExt || this.pendingFrames.length === 0) return;

    const disjoint = Boolean(
      this.gl.getParameter(this.timerExt.GPU_DISJOINT_EXT)
    );
    if (disjoint) {
      // GPU frequency/power state changed; invalidate all in-flight queries and clear stale readings
      const invalidated = this.pendingFrames.length;
      this.disjointCount += invalidated;
      this.droppedCount += invalidated;
      while (this.pendingFrames.length > 0) {
        const bundle = this.pendingFrames.shift()!;
        for (const item of bundle.items) {
          this.releaseQuery(item.query);
        }
      }
      this.lastCompletedGpuMs = null;
      this.lastCompletedPasses = createNullPassTimings();
      return;
    }

    while (this.pendingFrames.length > 0) {
      const oldest = this.pendingFrames[0];
      let allReady = true;
      for (const item of oldest.items) {
        const ready = this.gl.getQueryParameter(
          item.query,
          this.gl.QUERY_RESULT_AVAILABLE
        );
        if (!ready) {
          allReady = false;
          break;
        }
      }

      if (!allReady) {
        if (now - oldest.meta.submitTime > this.queryTimeoutMs) {
          this.pendingFrames.shift();
          for (const item of oldest.items) {
            this.releaseQuery(item.query);
          }
          this.timedOutCount++;
          this.droppedCount++;
          continue;
        }
        break;
      }

      this.pendingFrames.shift();
      const sums: Record<GpuPassName, number> = {
        oceanGeometry: 0,
        coastSurface: 0,
        coastFlow: 0,
        foamSim: 0,
        coastWetSpray: 0,
        skyPass: 0,
        oceanShading: 0,
        otherPasses: 0,
      };
      let totalMs = 0;

      for (const item of oldest.items) {
        const ns = Number(
          this.gl.getQueryParameter(item.query, this.gl.QUERY_RESULT) || 0
        );
        const ms = Math.max(0, ns / 1e6);
        sums[item.pass] += ms;
        totalMs += ms;
        this.releaseQuery(item.query);
      }

      const passTimings: GpuPassTimings = {
        oceanGeometryMs: sums.oceanGeometry,
        coastSurfaceMs: sums.coastSurface,
        coastFlowMs: sums.coastFlow,
        foamSimMs: sums.foamSim,
        coastWetSprayMs: sums.coastWetSpray,
        skyPassMs: sums.skyPass,
        oceanShadingMs: sums.oceanShading,
        otherPassesMs: sums.otherPasses,
      };

      this.completedQueue.push({
        meta: oldest.meta,
        totalMs,
        passes: passTimings,
      });

      this.lastCompletedGpuMs = totalMs;
      this.lastCompletedPasses = { ...passTimings };

      const alpha = 0.16;
      const smooth = (prev: number | null, next: number) =>
        prev === null ? next : prev * (1 - alpha) + next * alpha;

      this.smoothedGpuMs = smooth(this.smoothedGpuMs, totalMs);
      this.smoothedPasses = {
        oceanGeometryMs: smooth(
          this.smoothedPasses.oceanGeometryMs,
          sums.oceanGeometry
        ),
        coastSurfaceMs: smooth(
          this.smoothedPasses.coastSurfaceMs,
          sums.coastSurface
        ),
        coastFlowMs: smooth(this.smoothedPasses.coastFlowMs, sums.coastFlow),
        foamSimMs: smooth(this.smoothedPasses.foamSimMs, sums.foamSim),
        coastWetSprayMs: smooth(
          this.smoothedPasses.coastWetSprayMs,
          sums.coastWetSpray
        ),
        skyPassMs: smooth(this.smoothedPasses.skyPassMs, sums.skyPass),
        oceanShadingMs: smooth(
          this.smoothedPasses.oceanShadingMs,
          sums.oceanShading
        ),
        otherPassesMs: smooth(
          this.smoothedPasses.otherPassesMs,
          sums.otherPasses
        ),
      };
    }
  }

  /**
   * Drains the completed GPU frame queue so consumers (like BenchmarkRunner)
   * process each completed GPU frame exactly once.
   */
  public consumeCompletedGpuFrames(): CompletedGpuFrame[] {
    if (this.completedQueue.length === 0) return [];
    const out = this.completedQueue.slice();
    this.completedQueue.length = 0;
    return out;
  }

  /**
   * Invalidates and discards queued completed frames without touching in-flight GL queries.
   */
  public clearCompletedQueue(): void {
    this.completedQueue.length = 0;
  }

  // A restored context cannot reuse extensions or query objects from the lost one.
  public resetContext(): void {
    this.pendingFrames.length = this.queryPool.length = this.completedQueue.length = 0;
    this.currentFrameBundle = this.activeQuery = this.activePass = null;
    this.queryActiveOnGl = false;
    this.lastCompletedGpuMs = null;
    this.timerExt = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as DisjointTimerQueryWebGL2 | null;
  }

  public getSnapshot(params: {
    renderer: THREE.WebGLRenderer;
    effectiveDpr: number;
    renderSize?: [number,number];
    qualityPreset: string;
    foamSimSize: number;
    foamFieldSize: number;
    foamDetailSize: number;
    noiseTileBytes: number;
    fftEnabled: boolean;
    fftSize: number;
    bloomEnabled: boolean;
    cloudPixels: number;
    swashBytes: number;
    sprayBytes: number;
    supportsFloatRT: boolean;
    drawCalls: number;
    triangleCount: number;
    coastEstimate?: CoastMemoryEstimate;
  }): PerformanceSnapshot {
    const drawingBuffer = new THREE.Vector2();
    params.renderer.getDrawingBufferSize(drawingBuffer);
    const w = Math.max(1, Math.floor(params.renderSize?.[0]??drawingBuffer.x));
    const h = Math.max(1, Math.floor(params.renderSize?.[1]??drawingBuffer.y));

    const bppFloat = params.supportsFloatRT ? 8 : 4; // RGBA16F = 8B, RGBA8 = 4B
    const bppRgba8 = 4;

    let rtCount = 0;
    let totalBytes = 0;

    // 1. Only the scene target is written. Include its multisample storage,
    // resolved texture, depth and the separate premultiplied cloud buffer.
    rtCount += 2;
    const samples = params.supportsFloatRT ? 2 : 1;
    totalBytes += w * h * ((bppFloat + 4) * samples + (samples > 1 ? bppFloat : 0));
    // Full mip chain on the hemispherical cloud map and 48³ RGBA8 noise.
    totalBytes += params.swashBytes + params.sprayBytes;
    if (params.noiseTileBytes) {
      totalBytes += params.noiseTileBytes;
      rtCount++;
    }
    totalBytes += Math.ceil(params.cloudPixels * bppFloat * 4 / 3) + 48 ** 3 * bppRgba8;

    // 2. Bloom pass mip targets (5 levels x 2 ping-pong + bright pass = 11 internal targets when enabled)
    if (params.bloomEnabled) {
      rtCount += 11;
      let bw = Math.max(1, Math.floor(w / 2));
      let bh = Math.max(1, Math.floor(h / 2));
      totalBytes += bw * bh * bppFloat; // high-pass
      for (let i = 0; i < 5; i++) {
        totalBytes += bw * bh * bppFloat * 2;
        bw = Math.max(1, Math.floor(bw / 2));
        bh = Math.max(1, Math.floor(bh / 2));
      }
    }

    // 3. Global Foam Ping-Pong Simulation RTs (2x simSize^2)
    rtCount += 2;
    totalBytes += 2 * params.foamSimSize * params.foamSimSize * bppFloat;

    // 4. Baked Mipmapped Detail RTs: foamDetail (1024^2), rippleDetail (1024^2), rockDetail (512^2)
    rtCount += 3;
    totalBytes += Math.round(
      2 * params.foamDetailSize * params.foamDetailSize * bppRgba8 * 1.333
    );
    totalBytes += Math.round(512 * 512 * bppRgba8 * 1.333);

    // 5. Dual-cascade GPU FFT RTs (2 cascades x 5 RTs: pingA, pingB, dispRT, prevDispRT, slopeRT)
    if (params.fftEnabled) {
      rtCount += 10;
      totalBytes += 10 * params.fftSize * params.fftSize * 8;
    }

    // 6. V4.2 Coastal Interaction RTs + Static 3D Rock SDF (estimated)
    const coastEst = params.coastEstimate;
    let coastBytes = 0;
    if (coastEst) {
      rtCount += coastEst.renderTargets;
      coastBytes = coastEst.rtBytes + coastEst.staticTextureBytes;
      totalBytes += coastBytes;
    }

    const fps =
      this.smoothedFrameTimeMs > 0.01 ? 1000 / this.smoothedFrameTimeMs : 0;

    return {
      fps,
      frameTimeMs: this.smoothedFrameTimeMs,
      cpuFrameTimeMs: this.smoothedCpuMs,
      gpuTimingAvailable: this.gpuTimingSupported,
      gpuTimingStatus: this.gpuTimingSupported
        ? this.smoothedGpuMs !== null
          ? 'EXT_disjoint_timer_query_webgl2 (Async)'
          : 'Warming Up...'
        : 'GPU Timing Unavailable',
      gpuFrameTimeMs: this.smoothedGpuMs,
      gpuPasses: { ...this.smoothedPasses },
      gpuQueryCounters: this.getQueryCounters(),
      internalWidth: w,
      internalHeight: h,
      nativeDpr:
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      effectiveDpr: params.effectiveDpr,
      qualityPreset: params.qualityPreset,
      drawCalls: params.drawCalls,
      triangleCount: params.triangleCount,
      foamSimResolution: params.foamSimSize,
      foamCmPerTexel:
        (params.foamFieldSize * 100) / Math.max(1, params.foamSimSize),
      coastGridLabel: coastEst?.coastGridLabel ?? 'Off',
      activeRenderTargets: rtCount,
      estimatedRtMemoryMB: totalBytes / (1024 * 1024),
      estimatedCoastMemoryMB: coastBytes / (1024 * 1024),
      fallbackReason: coastEst?.fallbackReason ?? null,
      webglRenderer: this.webglRenderer,
    };
  }

  public dispose(): void {
    this.endActiveGpuPassInternal();
    this.passStack.length = 0;
    this.completedQueue.length = 0;
    while (this.pendingFrames.length > 0) {
      const b = this.pendingFrames.shift()!;
      for (const item of b.items) {
        this.gl.deleteQuery(item.query);
      }
    }
    while (this.queryPool.length > 0) {
      const q = this.queryPool.pop()!;
      this.gl.deleteQuery(q);
    }
  }
}
