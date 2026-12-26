# Changelog — Seawave V4.1.1

## V4.1.1 — Ocean Rendering Stabilization & Detail Refinement

Preserves all V4.1 achievements (grid-free ocean surface, natural wave volume, multi-layer aerated foam, atmospheric lighting) while fixing all 5 issues identified in V4.1 renders and adding local hardware GPU profiling & benchmarking.

### P0: Storm Wave Wall Vertical Streaking, Foam Stretching & Geometric Folding
- **Confirmed Root Causes (via Before Diagnostics `debug/p0_storm_before_diagnostics.png`)**:
  1. **Geometric Folding (`J <= 0`)**: Cumulative Gerstner horizontal steepness budget (`totalSteepBudget = 2.85`, multiplied by `shoalingBoost` up to `1.42x` + wave group boost + 2 FFT cascades at `chop = 1.56`) caused horizontal Jacobian determinants to turn negative along steep storm crests, folding adjacent vertices over each other and generating vertical triangle spikes.
  2. **Planar World-XZ Texture Projection (`vWorldPos.xz`)**: Sampling foam and micro-normals directly from displaced `vWorldPos.xz` collapsed horizontal UV spans on steep compressed wave walls, smearing bubbles and ripples into vertical streaks.
- **Fixes Implemented**:
  - Added a **C1-smooth asymptotic Jacobian Soft-Knee Limiter** (`waves.glsl`) and bounded horizontal steepness budgets (`WaveSpectrum.ts`: `totalSteepBudget <= 1.48`, per-wave `<= 0.26`, FFT chop `0.34 + 0.60 * steepness`) while **preserving 100% of vertical storm wave height & crest volume**. Minimum Jacobian stays safely positive (`J >= 0.26`, zero magenta folded regions).
  - Applied identical smooth scaling to both horizontal displacement and horizontal tangent derivatives so analytical surface normals match actual displaced geometry.
  - Refined foreground/midground radial mesh distribution (`OceanGeometry.ts`) for ~25% denser triangles across 5–60m storm wave walls.
  - Separated **macro foam history** (sampled at Lagrangian undeformed `vRestXZ`, matched 1:1 with `FOAM_SIM_FRAG`) from **micro/meso foam material** using **Deformation-Aware 3-Axis Triplanar + Slope-Arc Projection** (`foam.glsl`, `sampleFoamTriplanar`), eliminating vertical foam streaking while maintaining smooth temporal continuity across moving wave crests.
  - Upgraded baked `foamDetailRT` and `rippleDetailRT` textures from `512×512` to `1024×1024`.

### P1: Eliminating Distant Horizon Horizontal Banding
- **Confirmed Root Causes (via Before Diagnostics `debug/p1_horizon_before_diagnostics.png`)**:
  1. **Unfaded Distant `crestSSS`**: `sssDistFade` floored at `0.28` forever (`1.0 - smoothstep(42, 210, d) * 0.72`), lighting distant long swells parallel to the horizon as bright neon-turquoise (Sunny) or glowing orange (Sunset) horizontal stripes in `Water Refraction (10)`.
  2. **Unconvolved Mirror `skyRefl` + Near-Zero Toksvig Variance**: `filteredVar` was ~0.002 so distant roughness stayed flat (~0.03); when micro-ripples faded at ~80–180m, `skyRefl` snapped from bumpy mid-sky blue to a flat pale horizon mirror, amplified by flat-plane cloud reflections.
  3. **C1 Fog Kink & Horizon Elevation Mismatch**: `max(expFog, smoothstep(1450, 3400, dist))` introduced a derivative kink, and `computeHorizonFogColor` sampled `y = 0.018` vs sky dome `y = 0.0005` (creating a dark line right below the sunset horizon).
  4. **Narrow 160m × 160m Foam Simulation Boundary**: `smoothstep(0.01, 0.08, ...)` blended over only ~11m near `z = -144m` and `x = ±80m`.
- **Fixes Implemented**:
  - Faded `crestSSS` completely to `0.0` over `20m..115m` and converged far-range `waveShadow`/`troughAO` toward their true spatial mean (`0.82` / `0.88`).
  - Implemented **Roughness-Convolved Sky Reflection** + **Spherical-Shell Cloud Reflection** attenuated smoothly by Toksvig roughness & elevation.
  - Aligned `computeHorizonFogColor` elevation to `y = 0.004` and replaced `max()` with C1-smooth probabilistic horizon blending (`480m..3350m`).
  - Widened Ping-Pong foam simulation box boundary transition to ~32m (`smoothstep(0.015, 0.22, ...)`) strictly based on exact `uFoamFieldOrigin` / `uFoamFieldSize` world bounds.

### P1: Restoring Close-Range Micro Water Details (2–8cm, 8–30cm, 30–100cm)
- **Confirmed Root Causes**:
  1. `sampleSlopeStochastic` (`noise.glsl`) called bare `texture2D` on discontinuously jumped simplex triangle UVs (`R_i * uv + h_i`), causing WebGL2 hardware implicit `dFdx/dFdy` to select overly blurry high mip levels across every stochastic cell boundary.
  2. Layer B & C slope amplitudes were 3–5× too weak in calm/sunny wind while Layer A domain warp (`0.95 * 0.58 = 0.55m`) smeared 20–80cm wavelets into cloudy oil-paint blobs.
- **Fixes Implemented**:
  - Upgraded `sampleSlopeStochastic` to explicit **rotated `textureGrad` (`texture2DGradEXT`)** computed from continuous pre-jump UV derivatives.
  - Re-tuned `BAKE_RIPPLE_DETAIL_FRAG` (`1024×1024`) and `evaluateMicroSurfaceDetail` to deliver crisp **30–100cm** (Layer A), **8–30cm** (Layer B), and **2–8cm** (Layer C) wind ripples with controlled domain warp, physical trochoidal sharpening, Lagrangian arc-length steep-wall support, and physically calibrated Toksvig variance transfer into GGX roughness.
  - Added dedicated **`Micro Detail (V4.1.1)`** debug group with 6 physical parameters (`microDetailStrength`, `microDetailScale`, `microDetailFiltering`, `normalVarianceStrength`, `domainWarpStrength`, `surfaceDetailSharpness`).

### P1: Refining Sun Specular Reflections on the Ocean
- Incorporated **Sun Angular Radius** (`0.0095–0.019 rad`), Toksvig surface roughness, and a grazing wind-slope floor into GGX specular, eliminating the thin vertical pencil line near the sunset horizon.
- Re-calibrated multi-scale slope-driven discrete sparkling micro-glints clustered on sun-facing wave facets with clear ocean visible between glints, rare bright HDR pinpoint flashes, controlled Kaplanyan-Hill specular AA, and a natural **golden sunset reflection path** fanning from the horizon into fragmented foreground glints.

### P2: Foam System Verification & Synchronization
- Synchronized `FOAM_SIM_FRAG` (`FoamSystem.ts`) wave kinematics (wave groups, Stokes crest sharpness, wave asymmetry, Gerstner/FFT gain) 1:1 with `waves.glsl`.
- Added 7 independent foam validation debug views (`Foam Generation`, `Foam History`, `Foam Age`, `Foam Thickness`, `Submerged Bubbles`, `Foam Micro Detail`, `Final Foam Lighting`) and verified continuous 0s–5s wave-crest foam lifecycle.

### P2: Performance HUD, Async GPU Timer Queries & Local Hardware Benchmark
- Added toggleable **Performance HUD (`F`)** displaying FPS, Frame/CPU/Async GPU Frame Time, per-pass `EXT_disjoint_timer_query_webgl2` breakdown (`Ocean Geometry`, `Foam Simulation`, `Ocean Shading`, `Sky`, `Other` — or explicit `GPU Timing Unavailable`), Internal Resolution, DPR, Quality Preset, Draw Calls, Triangles, Foam Sim Resolution, Active Render Targets, Estimated RT Memory, and WebGL Renderer.
- Added automated **Local Hardware Benchmark (`B`)** testing Sunny → Windy → Rainy → Storm → Sunset → Overcast with locked camera/resolution, 3s warmup + 15s sampling per weather, Average FPS, Median/P95/P99 Frame Time, 1% Low FPS (with explicit formula), GPU timing when available, JSON export, and full state restoration.
- Added standalone double-click single-file HTML build (`npm run build:standalone` → `seawave_live_v4_1_1.html`).
