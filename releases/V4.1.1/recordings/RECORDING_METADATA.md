# Seawave V4.1.1 — 20s Continuous Motion Recordings Metadata

Because the remote Linux verification environment uses SwiftShader software WebGL2 and does not include `ffmpeg` / real-time screen video encoding, we provide **full, dense, continuous deterministic simulation frame sequences** plus lossless-timing animated WebP playbacks and 6-frame keyframe strips.

## Capture Specifications

| Sequence | Weather Preset | Simulation Span | Frame Count | Sampling Interval (`dt`) | Physics/Foam Substeps | Raw Frame Resolution | Animated Playback |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Storm 20s** | `storm` (wind 23.0 m/s, wave 2.35m, rain 100%) | `t = 0.0s .. 20.0s` (sim clock `10.0s .. 30.0s`) | 41 frames (`frame_000` .. `frame_040`) | `0.50 s` | 2 substeps (`0.25 s`) per frame | `1280 × 720` (High preset, 1024² foam, FFT ON) | `storm_20s_animated.webp` (`500 ms/frame`, 1:1 real-time) |
| **Sunny 20s** | `sunny` (wind 5.2 m/s, wave 0.82m, rain 0%) | `t = 0.0s .. 20.0s` (sim clock `10.0s .. 30.0s`) | 41 frames (`frame_000` .. `frame_040`) | `0.50 s` | 2 substeps (`0.25 s`) per frame | `1280 × 720` (High preset, 1024² foam, FFT ON) | `sunny_20s_animated.webp` (`500 ms/frame`, 1:1 real-time) |

## What to Inspect

- **`storm_20s_frames/` & `storm_20s_animated.webp`**: Confirm steep storm wave walls rise and roll with full volume without vertex folding, triangle spikes, or vertical foam streaking across all 20 seconds.
- **`sunny_20s_frames/` & `sunny_20s_animated.webp`**: Confirm crisp foreground 2–30cm micro-wind ripples drifting organically, natural sparkling sun glints without synchronized flashing, and a smooth banding-free horizon.
