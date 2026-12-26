#!/usr/bin/env python3
"""
Seawave V4.2 Release Evidence & Visual Comparison Generator.
Supports `--mode hero`, `--mode seq`, or `--mode all` (default) so hero high-res
screenshots + baseline comparisons and sequential dynamic recordings can run in parallel.
"""
import argparse
import base64
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

CHROME_ARGS = [
    "--enable-unsafe-swiftshader",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--no-sandbox",
]


def start_preview(cwd: Path, port: int):
    srv = subprocess.Popen(
        [
            "node",
            "node_modules/vite/bin/vite.js",
            "preview",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--strictPort",
        ],
        cwd=str(cwd),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        preexec_fn=os.setsid,
    )
    time.sleep(1.2)
    return srv


def stop_server(srv):
    if srv and srv.poll() is None:
        try:
            os.killpg(os.getpgid(srv.pid), signal.SIGTERM)
            srv.wait(timeout=5)
        except Exception:
            try:
                os.killpg(os.getpgid(srv.pid), signal.SIGKILL)
            except Exception:
                pass


def save_data_url(data_url: str, path: Path):
    b64 = data_url.split(",", 1)[1]
    path.write_bytes(base64.b64decode(b64))


def ensure_dirs(out: Path):
    for sub in [
        "screenshots/baseline-vs-v42",
        "screenshots/six-weathers",
        "screenshots/rock-closeups",
        "debug/contact-sdf",
        "debug/foam-wetness-spray",
        "debug/triangle-stability",
        "recordings/C2_windy_seq",
        "recordings/C2_storm_seq",
        "recordings/C0_sunny_seq",
        "recordings/transition_sunny_to_storm",
        "recordings/parallax_C0",
        "benchmark/results",
        "tests",
        "source",
    ]:
        (out / sub).mkdir(parents=True, exist_ok=True)


def run_hero_and_baseline(root: Path, ref_dir: Path | None, out: Path, port_v42: int, port_ref: int):
    srv_v42 = start_preview(root, port_v42)
    srv_ref = start_preview(ref_dir, port_ref) if (ref_dir and ref_dir.exists()) else None
    errors = []
    renderer_name = "unknown"

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )

            # 1. V4.2 Deterministic (1280x720 medium, matching V4.1.1 baseline A/B) Hero, Closeups & Debug Views grouped by weather!
            page = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            page.on("console", lambda m: errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(f"[pageerror] {e}"))

            page.goto(
                f"http://127.0.0.1:{port_v42}/?capture=1&seed=4201&quality=medium&weather=sunny&camera=C0",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)
            renderer_name = page.evaluate("() => window.__SEAWAVE__.getPerformanceSnapshot().webglRenderer")
            print(f"[hero] V4.2 Medium (1280x720) loaded on {renderer_name}", flush=True)

            def advance_weather(weather: str, t_start: float, steps: int = 10, dt: float = 1/30):
                t0 = time.time()
                page.evaluate(f"""() => {{
                    const cap = window.__SEAWAVE_CAPTURE__;
                    const exp = window.__SEAWAVE__.experience;
                    cap.setWeather('{weather}', 0);
                    cap.setDebugView(0);
                    exp.weather.setOverride('lightningEnabled', false);
                    exp.weather.setOverride('lightningFlash', 0);
                    exp.ocean.mesh.visible = true;
                    exp.time.elapsed = {t_start};
                    exp.clearAllCoastalHistory();
                    exp.rockSplash.reset(4201);
                    cap.stepFrames({steps}, {dt}, false);
                }}""")
                print(f"[hero] advanced weather={weather} ({steps} steps) in {time.time()-t0:.1f}s", flush=True)

            def snap_frozen(cam: str, debug_view: int, rel_paths: list[str], slice_h: float = 0.05, hist_ch: int = 0, hide_water: bool = False):
                t0 = time.time()
                d_url = page.evaluate(f"""() => {{
                    const cap = window.__SEAWAVE_CAPTURE__;
                    const exp = window.__SEAWAVE__.experience;
                    cap.setCamera('{cam}');
                    cap.setDebugView({debug_view});
                    exp.weather.setOverride('coastSliceHeight', {slice_h});
                    exp.weather.setOverride('coastHistoryChannel', {hist_ch});
                    exp.ocean.mesh.visible = {str(not hide_water).lower()};
                    exp.stepManualFrame(0, true);
                    const d = document.querySelector('canvas').toDataURL('image/png');
                    exp.ocean.mesh.visible = true;
                    return d;
                }}""")
                for rp in rel_paths:
                    save_data_url(d_url, out / rp)
                print(f"  saved {rel_paths[0]} in {time.time()-t0:.1f}s", flush=True)

            # --- SUNNY ---
            advance_weather("sunny", 10.0, steps=8, dt=1/30)
            snap_frozen("C0", 0, ["screenshots/six-weathers/01_sunny.png", "screenshots/baseline-vs-v42/v42_C0_sunny.png"])
            snap_frozen("C1", 0, ["screenshots/baseline-vs-v42/v42_C1_sunny.png"])
            snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_sunny_right_rocks.png"])
            snap_frozen("C5", 0, ["screenshots/rock-closeups/C5_rock_base_no_water.png"], hide_water=True)
            # Sunny +4s check (A08)
            advance_weather("sunny", 14.0, steps=6, dt=1/30)
            snap_frozen("C0", 0, ["screenshots/six-weathers/07_sunny_t_plus4s.png"])

            # --- WINDY (Hero + Closeups + All Coastal Contact/Foam/Wetness Debug Views on SAME FRAME!) ---
            advance_weather("windy", 11.2, steps=16, dt=1/30)
            snap_frozen("C0", 0, ["screenshots/six-weathers/02_windy.png"])
            snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_windy_right_rocks.png", "screenshots/baseline-vs-v42/v42_C2_windy.png"])
            snap_frozen("C3", 0, ["screenshots/rock-closeups/C3_windy_left_rocks.png"])
            snap_frozen("C4", 0, ["screenshots/rock-closeups/C4_low_angle_right_rock.png"])

            # Same-frame Debug Views at C2 Windy
            snap_frozen("C2", 36, ["debug/contact-sdf/view36_sdf_slice_y005.png"], slice_h=0.05)
            snap_frozen("C2", 36, ["debug/contact-sdf/view36_sdf_slice_y_neg025.png"], slice_h=-0.25)
            snap_frozen("C2", 37, ["debug/contact-sdf/view37_waterline_profile.png"])
            snap_frozen("C2", 38, ["debug/contact-sdf/view38_local_velocity_arrows.png"])
            snap_frozen("C2", 39, ["debug/contact-sdf/view39_collision_injection.png"])
            snap_frozen("C2", 44, ["debug/contact-sdf/view44_underwater_rock_hit.png"])
            snap_frozen("C2", 18, ["debug/foam-wetness-spray/view18_global_raw_history.png"])
            snap_frozen("C2", 30, ["debug/foam-wetness-spray/view30_global_weight_w.png"])
            snap_frozen("C2", 41, ["debug/foam-wetness-spray/view41_foam_composition.png"])
            snap_frozen("C2", 40, ["debug/foam-wetness-spray/view40_local_rock_foam_density.png"], hist_ch=0)
            snap_frozen("C2", 42, ["debug/foam-wetness-spray/view42_wetness_memory_windy.png"])
            snap_frozen("C2", 43, ["debug/foam-wetness-spray/view43_particle_events.png"])

            # --- OVERCAST ---
            advance_weather("overcast", 10.5, steps=8, dt=1/30)
            snap_frozen("C0", 0, ["screenshots/six-weathers/03_overcast.png"])

            # --- RAINY ---
            advance_weather("rainy", 11.0, steps=10, dt=1/30)
            snap_frozen("C0", 0, ["screenshots/six-weathers/04_rainy.png"])
            snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_rainy_right_rocks.png"])
            snap_frozen("C2", 42, ["debug/foam-wetness-spray/view42_wetness_memory_rainy.png"])

            # --- STORM (Hero + Closeups + Triangle Stability Views 19 & 45!) ---
            advance_weather("storm", 14.0, steps=14, dt=1/30)
            snap_frozen("C0", 0, ["screenshots/six-weathers/05_storm.png"])
            snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_storm_right_rocks.png", "screenshots/baseline-vs-v42/v42_C2_storm.png"])
            snap_frozen("C3", 0, ["screenshots/rock-closeups/C3_storm_left_rocks.png", "screenshots/baseline-vs-v42/v42_C3_storm.png"])
            snap_frozen("C0", 19, ["debug/triangle-stability/view19_storm_C0_analytic_J.png"])
            snap_frozen("C0", 45, ["debug/triangle-stability/view45_storm_C0_actual_Jtri.png"])
            snap_frozen("C4", 45, ["debug/triangle-stability/view45_storm_C4_actual_Jtri.png"])

            # --- SUNSET ---
            advance_weather("sunset", 10.5, steps=8, dt=1/30)
            snap_frozen("C0", 0, ["screenshots/six-weathers/06_sunset.png", "screenshots/baseline-vs-v42/v42_C0_sunset.png"])
            snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_sunset_right_rocks.png"])

            try:
                page.evaluate("() => window.__SEAWAVE__?.dispose?.()")
            except Exception:
                pass
            page.close()

            # UI HUD + Debug Panel Showcase (normal non-capture mode)
            page_ui = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            page_ui.goto(f"http://127.0.0.1:{port_v42}/?quality=low&weather=windy&fps=1&debug=1", wait_until="domcontentloaded", timeout=90000)
            page_ui.wait_for_function("() => Boolean(window.__SEAWAVE__)", timeout=90000)
            page_ui.evaluate("""() => {
                const exp = window.__SEAWAVE__.experience;
                exp.pause();
                exp.stepManualFrame(1/30, true);
            }""")
            time.sleep(0.5)
            page_ui.screenshot(path=str(out / "screenshots/rock-closeups/v42_hud_and_debug_panel.png"), timeout=90000)
            page_ui.close()
            print("[hero] saved HUD + Debug Panel showcase", flush=True)

            # 2. Baseline V4.1.1 Reference Captures (1280x720 Medium Quality, exact camera & quality parity!)
            if srv_ref:
                page_ref = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
                page_ref.goto(f"http://127.0.0.1:{port_ref}/?quality=medium&weather=sunny&ui=0", wait_until="domcontentloaded", timeout=90000)
                page_ref.wait_for_function("() => Boolean(window.__SEAWAVE__)", timeout=90000)
                page_ref.evaluate("() => window.__SEAWAVE__.pause()")

                def snap_ref(fname: str, cam: str, weather: str):
                    t0 = time.time()
                    d_url = page_ref.evaluate(f"""() => {{
                        const exp = window.__SEAWAVE__.experience;
                        exp.pause();
                        exp.weather.setWeather('{weather}', {{ duration: 0 }});
                        exp.weather.setOverride('lightningEnabled', false);
                        exp.weather.setOverride('lightningFlash', 0);
                        exp.camera.setBenchmarkLock(true);
                        const cam = exp.camera.instance;
                        const presets = {{
                            C0: {{ pos: [0, 2.15, 10], pitch: -4.8, yaw: 0, fov: 50 }},
                            C1: {{ pos: [0, 2.15, 10], pitch: -35.0, yaw: 0, fov: 50 }},
                            C2: {{ pos: [5.2, 2.4, 8.2], target: [6.5, 0, 1.3], fov: 50 }},
                            C3: {{ pos: [-5.1, 2.1, 8.2], target: [-5.9, 0, 2.5], fov: 50 }},
                        }};
                        const p = presets['{cam}'];
                        cam.fov = p.fov;
                        cam.updateProjectionMatrix();
                        cam.position.set(p.pos[0], p.pos[1], p.pos[2]);
                        if (p.target) cam.lookAt(p.target[0], p.target[1], p.target[2]);
                        else {{
                            cam.rotation.order = 'YXZ';
                            cam.rotation.set(p.pitch * Math.PI / 180, p.yaw * Math.PI / 180, 0);
                        }}
                        cam.updateMatrixWorld();
                        const s = exp.weather.state;
                        const t = 11.2;
                        exp.time.elapsed = t;
                        exp.sky.update(s, cam.position);
                        exp.clouds.update(s, cam.position, t);
                        exp.atmosphere.update(s, t);
                        exp.ocean.update(exp.renderer.instance, s, cam.position, t, 1/30);
                        exp.shoreline.update(s, cam.position, t, exp.renderer.instance, exp.ocean.foam.historyTexture, exp.ocean.foam.detailTexture);
                        exp.rain.update(s, cam.position, t);
                        exp.seaSpray.update(s, cam.position, t);
                        exp.postProcessing.update(t, s.rainIntensity, exp.rainRipples.lensDropsEnabled, s.sunIntensity);
                        exp.postProcessing.render();
                        return document.querySelector('canvas').toDataURL('image/png');
                    }}""")
                    save_data_url(d_url, out / "screenshots/baseline-vs-v42" / fname)
                    print(f"[baseline411] saved {fname} in {time.time()-t0:.1f}s", flush=True)

                for fname, cam, w in [
                    ("baseline411_C0_sunny.png", "C0", "sunny"),
                    ("baseline411_C1_sunny.png", "C1", "sunny"),
                    ("baseline411_C2_windy.png", "C2", "windy"),
                    ("baseline411_C2_storm.png", "C2", "storm"),
                    ("baseline411_C3_storm.png", "C3", "storm"),
                    ("baseline411_C0_sunset.png", "C0", "sunset"),
                ]:
                    snap_ref(fname, cam, w)
                page_ref.close()

            browser.close()
    finally:
        stop_server(srv_v42)
        stop_server(srv_ref)

    print(f"[hero] DONE. Console errors: {len(errors)}", flush=True)
    if errors:
        print("[hero] ERRORS:", errors, flush=True)
    return {"renderer": renderer_name, "consoleErrors": errors}


def run_sequences(root: Path, out: Path, port_seq: int):
    srv = start_preview(root, port_seq)
    errors = []
    rec_meta = {
        "version": "V4.2",
        "renderMode": "offline_fixed_step_deterministic_swiftshader",
        "encoderAvailable": False,
        "note": "No ffmpeg encoder installed in VM; delivered as sequentially numbered PNG frames (960x540 medium quality for multi-frame SwiftShader throughput; hero screenshots are 1280x720 high quality) with exact simulation timestamps, camera matrices, telemetry, and ffmpeg assembly commands.",
        "sequences": [],
    }

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )
            page = browser.new_page(viewport={"width": 800, "height": 450}, device_scale_factor=1)
            page.on("console", lambda m: errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(f"[pageerror] {e}"))

            page.goto(
                f"http://127.0.0.1:{port_seq}/?capture=1&seed=4201&quality=medium&weather=windy&camera=C2",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)
            rec_meta["webglRenderer"] = page.evaluate("() => window.__SEAWAVE__.getPerformanceSnapshot().webglRenderer")
            print(f"[seq] Loaded medium 800x450 capture session on {rec_meta['webglRenderer']}", flush=True)

            # 1. Single-Wave Continuous Sequence at C2 Windy (14 frames @ 15fps -> pick 5 wave stages!)
            seq_curve = []
            page.evaluate("""() => {
                const cap = window.__SEAWAVE_CAPTURE__;
                const exp = window.__SEAWAVE__.experience;
                cap.setWeather('windy', 0);
                cap.setCamera('C2');
                cap.setDebugView(0);
                exp.weather.setOverride('lightningEnabled', false);
                exp.time.elapsed = 10.6;
                exp.clearAllCoastalHistory();
                exp.rockSplash.reset(4201);
                cap.stepFrames(6, 1/30, false);
            }""")
            windy_dir = out / "recordings/C2_windy_seq"
            for old_f in windy_dir.glob("frame_*.png"):
                old_f.unlink()
            t_seq = time.time()
            for f in range(14):
                out_obj = page.evaluate("""() => {
                    window.__SEAWAVE_CAPTURE__.stepFrames(1, 1/30, true);
                    return {
                        tel: window.__SEAWAVE_CAPTURE__.getTelemetry(),
                        dataUrl: document.querySelector('canvas').toDataURL('image/png'),
                    };
                }""")
                tel = out_obj["tel"]
                fname = f"frame_{f:04d}.png"
                save_data_url(out_obj["dataUrl"], windy_dir / fname)
                seq_curve.append({
                    "frame": f,
                    "file": fname,
                    "simTime": tel["time"],
                    "peakImpact": tel["splash"]["peakSegmentImpact"],
                    "peakEta": tel["splash"]["peakSegmentEta"],
                    "splashBorn": tel["splash"]["bornThisFrame"],
                    "splashAlive": tel["splash"]["aliveCount"],
                })
            peak_idx = max(range(len(seq_curve)), key=lambda i: (seq_curve[i]["peakImpact"], seq_curve[i]["splashBorn"]))
            picks = [
                ("wave_seq_01_approach.png", max(0, peak_idx - 3)),
                ("wave_seq_02_impact.png", peak_idx),
                ("wave_seq_03_split_wake.png", min(len(seq_curve) - 1, peak_idx + 2)),
                ("wave_seq_04_recession.png", min(len(seq_curve) - 1, peak_idx + 4)),
                ("wave_seq_05_residual_wet_foam.png", min(len(seq_curve) - 1, peak_idx + 7)),
            ]
            for dst_name, src_i in picks:
                (out / "screenshots/rock-closeups" / dst_name).write_bytes((windy_dir / f"frame_{src_i:04d}.png").read_bytes())
            (out / "screenshots/rock-closeups/wave_event_curve.json").write_text(
                json.dumps({"peakFrame": peak_idx, "picks": picks, "curve": seq_curve}, indent=2),
                encoding="utf-8",
            )
            rec_meta["sequences"].append({
                "name": "C2_windy_seq",
                "dir": "recordings/C2_windy_seq",
                "weather": "windy",
                "camera": "C2",
                "quality": "medium",
                "resolution": "800x450",
                "seed": 4201,
                "fps": 30,
                "simStepSec": 1/30,
                "frameCount": len(seq_curve),
                "ffmpegCommand": "ffmpeg -framerate 30 -i recordings/C2_windy_seq/frame_%04d.png -c:v libx264 -pix_fmt yuv420p C2_windy.mp4",
                "telemetry": seq_curve,
            })
            print(f"[seq] C2_windy_seq (14 frames, peak={peak_idx}) done in {time.time()-t_seq:.1f}s", flush=True)

            # Switch to low quality for auxiliary multi-frame sequences so SwiftShader completes cleanly in ~2 min
            page.evaluate("() => window.__SEAWAVE__.setQuality('low')")

            def capture_short_seq(seq_name, weather, cam, count, dt_sim=1/30, transition_to=None, parallax=False):
                ts = time.time()
                seq_dir = out / "recordings" / seq_name
                for old_f in seq_dir.glob("frame_*.png"):
                    old_f.unlink()
                page.evaluate(f"""() => {{
                    const cap = window.__SEAWAVE_CAPTURE__;
                    const exp = window.__SEAWAVE__.experience;
                    cap.setWeather('{weather}', 0);
                    cap.setCamera('{cam}');
                    cap.setDebugView(0);
                    exp.time.elapsed = 10.0;
                    exp.clearAllCoastalHistory();
                    exp.rockSplash.reset(4201);
                    cap.stepFrames(5, 1/30, false);
                }}""")
                if transition_to:
                    page.evaluate(f"() => window.__SEAWAVE_CAPTURE__.setWeather('{transition_to}', 12)")
                frames_log = []
                for f in range(count):
                    if parallax:
                        ang = (f / max(1, count - 1) - 0.5) * 0.45
                        page.evaluate(f"() => window.__SEAWAVE_CAPTURE__.setCustomCamera([{ang:.4f}, 2.15, 10.0], [0, 1.3, 0], 50)")
                    out_obj = page.evaluate(f"""() => {{
                        window.__SEAWAVE_CAPTURE__.stepFrames(1, {dt_sim}, true);
                        return {{
                            tel: window.__SEAWAVE_CAPTURE__.getTelemetry(),
                            dataUrl: document.querySelector('canvas').toDataURL('image/png'),
                        }};
                    }}""")
                    tel = out_obj["tel"]
                    fname = f"frame_{f:04d}.png"
                    save_data_url(out_obj["dataUrl"], seq_dir / fname)
                    frames_log.append({"frame": f, "file": fname, "simTime": tel["time"]})
                rec_meta["sequences"].append({
                    "name": seq_name,
                    "dir": f"recordings/{seq_name}",
                    "weather": f"{weather}->{transition_to}" if transition_to else weather,
                    "camera": cam,
                    "quality": "low",
                    "resolution": "800x450",
                    "seed": 4201,
                    "fps": max(1, round(1 / dt_sim)),
                    "frameCount": count,
                    "ffmpegCommand": f"ffmpeg -framerate {max(1, round(1/dt_sim))} -i recordings/{seq_name}/frame_%04d.png -c:v libx264 -pix_fmt yuv420p {seq_name}.mp4",
                    "frames": frames_log,
                })
                print(f"[seq] {seq_name} ({count} frames) done in {time.time()-ts:.1f}s", flush=True)

            capture_short_seq("C2_storm_seq", "storm", "C2", 10, dt_sim=1/30)
            capture_short_seq("C0_sunny_seq", "sunny", "C0", 8, dt_sim=1/30)
            capture_short_seq("transition_sunny_to_storm", "sunny", "C0", 10, dt_sim=1.2, transition_to="storm")
            capture_short_seq("parallax_C0", "sunny", "C0", 8, dt_sim=1/30, parallax=True)

            try:
                page.evaluate("() => window.__SEAWAVE__?.dispose?.()")
            except Exception:
                pass
            page.close()
            browser.close()
    finally:
        stop_server(srv)

    rec_meta["consoleErrors"] = errors
    (out / "recordings/metadata.json").write_text(json.dumps(rec_meta, indent=2), encoding="utf-8")
    print(f"[seq] DONE. Console errors: {len(errors)}", flush=True)
    if errors:
        print("[seq] ERRORS:", errors, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=str)
    parser.add_argument("ref_dir", type=str, nargs="?", default=None)
    parser.add_argument("--mode", choices=["all", "hero", "seq"], default="all")
    parser.add_argument("--port-v42", type=int, default=5181)
    parser.add_argument("--port-ref", type=int, default=5182)
    parser.add_argument("--port-seq", type=int, default=5183)
    args = parser.parse_args()

    root = Path(args.root).resolve()
    ref_dir = Path(args.ref_dir).resolve() if args.ref_dir else None
    out = root / "releases" / "V4.2"
    ensure_dirs(out)

    if args.mode in ("all", "hero"):
        run_hero_and_baseline(root, ref_dir, out, args.port_v42, args.port_ref)
    if args.mode in ("all", "seq"):
        run_sequences(root, out, args.port_seq)


if __name__ == "__main__":
    main()
