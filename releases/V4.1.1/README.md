# Seawave V4.1.1 — Ocean Rendering Stabilization & Detail Refinement

> **Version**: V4.1.1 (Preserving all V4.1 grid-free surface, wave volume, aerated foam, and lighting achievements while resolving all 5 exposed visual/engineering issues prior to V4.2 Coastal Rock Interaction).

## Quick Start (Double-Click Standalone HTML)

1. Double-click **`seawave_live_v4_1_1.html`** directly in Chrome, Edge, Firefox, or Safari.
   - Completely self-contained (~820 KB single file, IIFE bundle, inline CSS/JS/GLSL, zero external assets, works directly via `file://` with zero local server).
2. Or develop from full source in `source/seawave_v4_1_1_source.tar.gz`:
   ```bash
   npm ci
   npm run dev              # Live dev server
   npm run build            # Standard web build (dist/)
   npm run build:standalone # Single-file double-click HTML (dist-standalone/index.html)
   ```

## Interactive Controls & Keyboard Shortcuts

| Key / Button | Function |
| :--- | :--- |
| **`1` – `6`** | Smoothly transition between Sunny, Windy, Overcast, Rainy, Storm, Sunset |
| **`F`** / `性能 (F)` | Toggle **Performance HUD** (FPS, Frame/CPU/Async GPU time, per-pass GPU breakdown, Resolution, DPR, Preset, Draw Calls, Triangles, Foam Sim Res, Active RTs, Est. RT VRAM, WebGL Renderer) |
| **`B`** / `跑分 (B)` | Launch **Local Hardware Benchmark** (Sunny → Windy → Rainy → Storm → Sunset → Overcast; fixed camera & resolution; 3s warmup + 15s sampling per preset; exports JSON) |
| **`Esc`** | Cancel running benchmark and restore previous weather & settings |
| **`D`** / `调试 (D)` | Toggle **V4.1.1 Debug Panel** (36 Shader Diagnostic Views, 10 Layer Switches, Dedicated `Micro Detail (V4.1.1)` group, Ocean Surface, Wave Dynamics, Foam Material) |
| **`H`** / `纯净背景` | Toggle Pure Background mode (hide all UI) |

## Delivery Structure

```text
V4.1.1/
├── seawave_live_v4_1_1.html           # Double-click standalone runnable HTML
├── README.md                          # This guide
├── CHANGELOG.md                       # Complete V4.1 -> V4.1.1 root causes & technical fixes
├── screenshots/                       # 1920x1080 High-quality captures (01..08 + HUD + Debug Panel)
├── debug/                             # P0/P1 before & after diagnostics, 7 foam debug views, 6-frame foam lifecycle, 5 V4.1 vs V4.1.1 comparison plates
├── recordings/                        # 20s Storm & Sunny continuous raw frames (41 frames, dt=0.5s) + animated WebP + contact strips
├── benchmark/                         # Local GPU acceptance guide + verified JSON schema sample
└── source/                            # Full editable TypeScript + GLSL source archive
```

## Key V4.1.1 Diagnostic Debug Views (`D` → Shader Output)

- **P0 Geometry & Foam Stretch Diagnostics**: `Wireframe (21)`, `World Pos (14)`, `Displaced Pos (22)`, `Wave Jacobian Determinant (19)` (highlights `J <= 0` in magenta), `Surface Slope (23)`, `Triangle Stretch Ratio (24)`, `Foam UV (25)`, `Foam History (18)`, `Foam Mask/Final (12)`, `Normal Direction (26)`.
- **P1 Horizon Banding Diagnostics**: `LOD Level Debug (27)`, `Distance Fade (28)`, `Normal Variance (29)`, `Surface Roughness (7)`, `Water Reflection (9)`, `Water Refraction (10)`, `Foam Simulation Bounds (30)`, `Fog Factor (31)`.
- **P2 Foam Lifecycle Validation**: `Foam Generation (32)`, `Foam History (18)`, `Foam Age/Freshness (33)`, `Foam Thickness (16)`, `Submerged Bubble Concentration (17)`, `Foam Micro Detail (34)`, `Final Foam Lighting (35)`.

## Dedicated `Micro Detail (V4.1.1)` Physical Parameters

All 6 parameters participate directly in physical normal synthesis, anisotropic Nyquist/mip-grad filtering, and Toksvig normal-variance roughness (zero screen-space fake sharpening):
- `microDetailStrength`
- `microDetailScale`
- `microDetailFiltering`
- `normalVarianceStrength`
- `domainWarpStrength`
- `surfaceDetailSharpness`

## Accepted Scope Boundaries (Deferred to Later Versions)

- No hollow plunging/curling wave tubes.
- Retained 160m × 160m world-space Ping-Pong foam history domain (`1024²` = `15.6 cm/texel` in High mode).
- No full fluid dynamics / SPH solver or FFT architectural rewrite.
- No coastal rock geometry/material or sky/cloud deck overhaul (deferred to V4.2).
