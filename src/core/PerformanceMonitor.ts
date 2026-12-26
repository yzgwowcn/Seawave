import * as THREE from 'three';

export type GpuPassName =
  | 'oceanGeometry'
  | 'foamSim'
  | 'oceanShading'
  | 'skyPass'
  | 'otherPasses';

export interface GpuPassTimings {
  oceanGeometryMs: number | null;
  foamSimMs: number | null;
  oceanShadingMs: number | null;
  skyPassMs: number | null;
  otherPassesMs: number | null;
}

export interface PerformanceSnapshot {
  fps: number;
  frameTimeMs: number;
  cpuFrameTimeMs: number;
  gpuTimingAvailable: boolean;
  gpuTimingStatus: string;
  gpuFrameTimeMs: number | null;
  gpuPasses: GpuPassTimings;
  internalWidth: number;
  internalHeight: number;
  nativeDpr: number;
  effectiveDpr: number;
  qualityPreset: string;
  drawCalls: number;
  triangleCount: number;
  foamSimResolution: number;
  foamCmPerTexel: number;
  activeRenderTargets: number;
  estimatedRtMemoryMB: number;
  webglRenderer: string;
}

interface DisjointTimerQueryWebGL2 {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

interface FrameQueryBundle {
  items: Array<{ pass: GpuPassName; query: WebGLQuery }>;
}

/**
 * Non-blocking real-time CPU + async WebGL2 GPU performance profiler.
 * Uses EXT_disjoint_timer_query_webgl2 with deferred polling (never blocks or flushes GPU pipeline!).
 * Gracefully reports "GPU Timing Unavailable" when the extension is absent or disabled.
 */
export class PerformanceMonitor {
  private readonly gl: WebGL2RenderingContext;
  private readonly timerExt: DisjointTimerQueryWebGL2 | null;
  private readonly queryPool: WebGLQuery[] = [];
  private readonly pendingFrames: FrameQueryBundle[] = [];

  private currentFrameBundle: FrameQueryBundle | null = null;
  private activePass: GpuPassName | null = null;
  private activeQuery: WebGLQuery | null = null;
  private queryActiveOnGl = false;

  public readonly gpuTimingSupported: boolean;
  public webglRenderer = 'Unavailable (Browser Masked)';

  private smoothedFrameTimeMs = 16.67;
  private smoothedCpuMs = 4.0;
  private smoothedGpuMs: number | null = null;
  private smoothedPasses: GpuPassTimings = {
    oceanGeometryMs: null,
    foamSimMs: null,
    oceanShadingMs: null,
    skyPassMs: null,
    otherPassesMs: null,
  };

  private lastFrameTimestamp = 0;
  private lastRawFrameTimeMs = 16.67;
  private lastRawCpuMs = 0;
  private lastCompletedGpuMs: number | null = null;
  private lastCompletedPasses: GpuPassTimings = {
    oceanGeometryMs: null,
    foamSimMs: null,
    oceanShadingMs: null,
    skyPassMs: null,
    otherPassesMs: null,
  };

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const ext = gl.getExtension(
      'EXT_disjoint_timer_query_webgl2'
    ) as DisjointTimerQueryWebGL2 | null;
    this.timerExt = ext;
    this.gpuTimingSupported = Boolean(ext);

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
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

  public beginFrame(now: number): void {
    if (this.lastFrameTimestamp > 0) {
      const dtMs = Math.max(0.1, now - this.lastFrameTimestamp);
      this.lastRawFrameTimeMs = dtMs;
      // Only smooth non-paused reasonable deltas (<500ms)
      if (dtMs < 500) {
        this.smoothedFrameTimeMs = this.smoothedFrameTimeMs * 0.88 + dtMs * 0.12;
      }
    }
    this.lastFrameTimestamp = now;

    if (this.timerExt) {
      this.pollCompletedGpuQueries();
      // Cap queued frames to avoid unbounded allocations if GPU lags
      if (this.pendingFrames.length < 6) {
        this.currentFrameBundle = { items: [] };
      } else {
        this.currentFrameBundle = null;
      }
    }
  }

  public endFrame(cpuDurationMs: number): void {
    this.endActiveGpuPass();
    this.lastRawCpuMs = cpuDurationMs;
    this.smoothedCpuMs = this.smoothedCpuMs * 0.88 + cpuDurationMs * 0.12;

    if (this.currentFrameBundle) {
      if (this.currentFrameBundle.items.length > 0) {
        this.pendingFrames.push(this.currentFrameBundle);
      }
      this.currentFrameBundle = null;
    }
  }

  public beginGpuPass(pass: GpuPassName): void {
    if (!this.timerExt || !this.currentFrameBundle) return;
    // WebGL2 allows at most one TIME_ELAPSED_EXT query active at once
    if (this.queryActiveOnGl) {
      this.endActiveGpuPass();
    }
    const q = this.acquireQuery();
    if (!q) return;
    try {
      this.gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, q);
      this.activePass = pass;
      this.activeQuery = q;
      this.queryActiveOnGl = true;
    } catch {
      this.releaseQuery(q);
    }
  }

  public endGpuPass(pass?: GpuPassName): void {
    if (!this.queryActiveOnGl) return;
    if (pass && this.activePass !== pass) return;
    this.endActiveGpuPass();
  }

  private endActiveGpuPass(): void {
    if (!this.timerExt || !this.queryActiveOnGl || !this.activeQuery || !this.activePass) {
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
    if (this.queryPool.length < 48) {
      this.queryPool.push(q);
    } else {
      this.gl.deleteQuery(q);
    }
  }

  private pollCompletedGpuQueries(): void {
    if (!this.timerExt || this.pendingFrames.length === 0) return;

    const disjoint = Boolean(this.gl.getParameter(this.timerExt.GPU_DISJOINT_EXT));
    if (disjoint) {
      // GPU frequency/power state changed; discard stale frames cleanly
      while (this.pendingFrames.length > 0) {
        const bundle = this.pendingFrames.shift()!;
        for (const item of bundle.items) {
          this.releaseQuery(item.query);
        }
      }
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
      if (!allReady) break;

      this.pendingFrames.shift();
      const sums: Record<GpuPassName, number> = {
        oceanGeometry: 0,
        foamSim: 0,
        oceanShading: 0,
        skyPass: 0,
        otherPasses: 0,
      };
      let totalMs = 0;

      for (const item of oldest.items) {
        const ns = Number(this.gl.getQueryParameter(item.query, this.gl.QUERY_RESULT) || 0);
        const ms = ns / 1e6;
        sums[item.pass] += ms;
        totalMs += ms;
        this.releaseQuery(item.query);
      }

      this.lastCompletedGpuMs = totalMs;
      this.lastCompletedPasses = {
        oceanGeometryMs: sums.oceanGeometry,
        foamSimMs: sums.foamSim,
        oceanShadingMs: sums.oceanShading,
        skyPassMs: sums.skyPass,
        otherPassesMs: sums.otherPasses,
      };

      const alpha = 0.16;
      const smooth = (prev: number | null, next: number) =>
        prev === null ? next : prev * (1 - alpha) + next * alpha;

      this.smoothedGpuMs = smooth(this.smoothedGpuMs, totalMs);
      this.smoothedPasses = {
        oceanGeometryMs: smooth(this.smoothedPasses.oceanGeometryMs, sums.oceanGeometry),
        foamSimMs: smooth(this.smoothedPasses.foamSimMs, sums.foamSim),
        oceanShadingMs: smooth(this.smoothedPasses.oceanShadingMs, sums.oceanShading),
        skyPassMs: smooth(this.smoothedPasses.skyPassMs, sums.skyPass),
        otherPassesMs: smooth(this.smoothedPasses.otherPassesMs, sums.otherPasses),
      };
    }
  }

  public getSnapshot(params: {
    renderer: THREE.WebGLRenderer;
    effectiveDpr: number;
    qualityPreset: string;
    foamSimSize: number;
    foamFieldSize: number;
    foamDetailSize: number;
    fftEnabled: boolean;
    fftSize: number;
    bloomEnabled: boolean;
    supportsFloatRT: boolean;
    drawCalls: number;
    triangleCount: number;
  }): PerformanceSnapshot {
    const drawingBuffer = new THREE.Vector2();
    params.renderer.getDrawingBufferSize(drawingBuffer);
    const w = Math.max(1, Math.round(drawingBuffer.x));
    const h = Math.max(1, Math.round(drawingBuffer.y));

    const bppFloat = params.supportsFloatRT ? 8 : 4; // RGBA16F = 8B, RGBA8 = 4B
    const bppRgba8 = 4;

    let rtCount = 0;
    let totalBytes = 0;

    // 1. Main EffectComposer ping-pong HDR buffers (2x full-res, write buffer has 2x MSAA when float supported)
    rtCount += 2;
    const msaaSamples = params.supportsFloatRT ? 2 : 1;
    totalBytes += w * h * bppFloat * msaaSamples; // writeBuffer
    totalBytes += w * h * bppFloat; // readBuffer + depth
    totalBytes += w * h * 4; // depth buffer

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

    // 3. Foam Ping-Pong Simulation RTs (2x simSize^2)
    rtCount += 2;
    totalBytes += 2 * params.foamSimSize * params.foamSimSize * bppFloat;

    // 4. Baked Mipmapped Detail RTs: foamDetail (1024^2), rippleDetail (1024^2), rockDetail (512^2)
    rtCount += 3;
    totalBytes += Math.round(2 * params.foamDetailSize * params.foamDetailSize * bppRgba8 * 1.333);
    totalBytes += Math.round(512 * 512 * bppRgba8 * 1.333);

    // 5. Dual-cascade GPU FFT RTs (2 cascades x 4 RTs: pingA, pingB, dispRT, slopeRT)
    if (params.fftEnabled) {
      rtCount += 8;
      totalBytes += 8 * params.fftSize * params.fftSize * 8;
    }

    const fps = this.smoothedFrameTimeMs > 0.01 ? 1000 / this.smoothedFrameTimeMs : 0;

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
      internalWidth: w,
      internalHeight: h,
      nativeDpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      effectiveDpr: params.effectiveDpr,
      qualityPreset: params.qualityPreset,
      drawCalls: params.drawCalls,
      triangleCount: params.triangleCount,
      foamSimResolution: params.foamSimSize,
      foamCmPerTexel: (params.foamFieldSize * 100) / Math.max(1, params.foamSimSize),
      activeRenderTargets: rtCount,
      estimatedRtMemoryMB: totalBytes / (1024 * 1024),
      webglRenderer: this.webglRenderer,
    };
  }

  public dispose(): void {
    this.endActiveGpuPass();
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
