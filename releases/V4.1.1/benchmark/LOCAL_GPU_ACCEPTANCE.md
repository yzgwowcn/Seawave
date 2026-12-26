# Seawave V4.1.1 — Local Hardware GPU Acceptance & Benchmark Guide

> **Important Note**: Remote verification in this workspace runs under **SwiftShader (CPU software rasterizer)**. SwiftShader FPS is **never** representative of real GPU performance. Use the built-in Performance HUD (`F`) and Local Benchmark (`B`) directly on your local discrete GPU.

## Quick Local Acceptance Steps

1. Double-click `seawave_live_v4_1_1.html` directly in Chrome or Edge (no local server required).
2. Press **`F`** to open the **Performance HUD** and verify:
   - Real-time `FPS`, `Frame Time`, `CPU Frame Time`
   - `GPU Frame Time` and per-pass async GPU timings (`Ocean Geometry Pass`, `Foam Simulation Pass`, `Ocean Shading Pass`, `Sky Pass`, `Other Passes`) when `EXT_disjoint_timer_query_webgl2` is exposed by your browser/driver (otherwise explicitly displays `GPU Timing Unavailable`)
   - `Internal Render Resolution`, `Device Pixel Ratio`, `Quality Preset`
   - `Draw Calls`, `Triangle Count`, `Foam Sim Resolution` (`1024²`, `15.6 cm/px`), `Active Render Targets`, `Est. RT Memory (MB)`, and `WebGL Renderer`
3. Press **`B`** (or click **`跑分 (B)`**) to run the automated 6-weather local benchmark:
   - Order: **Sunny → Windy → Rainy → Storm → Sunset → Overcast**
   - Locks camera pose, disables dynamic resolution scaling, stabilizes weather, runs **3s warmup + 15s sampling** per preset (~108s total).
   - Press `Esc` at any time to cancel and immediately restore your previous weather/settings.
4. When finished, click **`导出 JSON`** to save `seawave_v4_1_1_benchmark_<timestamp>.json`.

## Metrics Recorded Per Weather

- `averageFps`: `1000 / mean(frameTimeMs)`
- `medianFrameTimeMs`: 50th percentile frame time
- `p95FrameTimeMs` / `p99FrameTimeMs`: 95th and 99th percentile frame times
- `onePercentLowFps`: `1000 / mean(slowest 1% of sampled frame times, min 1 frame)`
- `avgCpuFrameTimeMs`
- `avgGpuFrameTimeMs`, `p95GpuFrameTimeMs`, `avgGpuPassesMs` (when `EXT_disjoint_timer_query_webgl2` is available)

## What Needs Local Discrete GPU Verification

1. **Sustained 60+ FPS @ 1920×1080 & 2560×1440 (High Preset)** across all 6 weathers (especially `Storm` + `Windy` with 1024² Ping-Pong Foam + 2×128² Stockham FFT + 1024² Triplanar Detail + 28-step Volumetric Clouds).
2. **Per-Pass GPU Budget Breakdown** (`Ocean Shading Pass` vs `Foam Simulation Pass` vs `Sky Pass` vs `Ocean Geometry Pass` vs `Other Passes`) via `EXT_disjoint_timer_query_webgl2`.
3. **1% Low FPS & Frame Pacing Stability** during 12s weather transitions and camera parallax motion.
4. **Temporal Specular Anti-Aliasing** in real-time 60Hz+ motion on Sunny and Sunset (verifying zero sub-pixel shimmer at the horizon).
5. **Near-Field Foam Cascade Cost-Benefit** (only consider adding a 24m×24m @ 512² second cascade if local close-up inspection shows 15.6 cm/px macro foam edges are still visibly blocky AND GPU headroom permits an additional ~0.4–0.8 ms/frame).
