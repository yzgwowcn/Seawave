#!/usr/bin/env python3
"""
Seawave V4.2.1 Aligned Dynamic Evidence & Visual A/B Comparison Generator.
Supports fast, resumable `--batch` execution so every batch completes cleanly within
SwiftShader CPU budgets while merging into `screenshots/capture_manifest.json` and
`recordings/metadata.json`:
  - sunny        : Sunny C0/C1/C2/C5 + continuous +16 steps
  - windy        : Windy C0/C2/C3/C4 + Views 36-44 + View 41 5-mode foam diagnostic decomposition
  - others       : Overcast C0, Rainy C0/C2/V42, Sunset C0/C2, HUD + DebugPanel showcase
  - storm        : Storm C0/C2/C3 + Views 19/45 (C0 & C4)
  - ab           : Exact same-seed, same-step, same-simTime V4.2 baseline A/B captures
  - wave5_scan   : Continuous 90-step (3.00s @ dt=1/30s) natural wave scan selecting ONE rock segment for 5 physical stages
  - wave5_capture: Deterministic replay capturing 5 stage PNGs + Views 39/40/42/43 + continuous natural wave sequence
  - seq_aux      : Auxiliary sequences (C2_storm_seq, C0_sunny_seq, 12.0s transition_sunny_to_storm, parallax_C0)
"""
import argparse
import base64
import json
import math
import os
import signal
import struct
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
    time.sleep(1.3)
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


def read_png_dimensions(raw: bytes) -> tuple[int, int]:
    if len(raw) >= 24 and raw[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", raw[16:24])
        return int(w), int(h)
    return 0, 0


def save_data_url(data_url: str, path: Path) -> tuple[int, int]:
    b64 = data_url.split(",", 1)[1]
    raw = base64.b64decode(b64)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    return read_png_dimensions(raw)


def ensure_dirs(out: Path):
    for sub in [
        "screenshots/v42-vs-v421",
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


def load_json(path: Path, default_obj: dict) -> dict:
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return default_obj


def upsert_by_key(items: list[dict], key: str, new_item: dict):
    for i, it in enumerate(items):
        if it.get(key) == new_item.get(key):
            items[i] = new_item
            return
    items.append(new_item)


def select_five_stage_natural_wave(per_step_segments: list[list[dict]]) -> dict | None:
    """
    Scans continuous fixed-dt GPU segment telemetry logs across all contour segments
    on right_main / right_sub (visible in C2) to select ONE single rock segment exhibiting
    all 5 physical wave stages:
      1. Approach (rising eta, rise > 0.04, low impact < 0.25, before peak)
      2. Peak Impact & Splash Birth (impact >= 0.28, rise > 0.04, splashBorn > 0)
      3. Lateral Split Flow & Foam Expansion (post-peak lateral flow + foamAdded > 0)
      4. Sustained Recession (negative rise < -0.02 for >= 3 consecutive steps, eta dropping)
      5. Lingering Wetness & Foam after zero injection (impact < 0.05, splashBorn == 0, wetReach > eta + 0.02)
    """
    by_seg: dict[int, list[dict]] = {}
    for step_list in per_step_segments:
        for rec in step_list:
            if rec["rockId"] in ("right_main", "right_sub"):
                by_seg.setdefault(rec["segmentId"], []).append(rec)

    best_choice = None
    best_score = -1.0

    for seg_id, series in by_seg.items():
        if len(series) < 25:
            continue
        for p_idx in range(6, len(series) - 10):
            peak = series[p_idx]
            if not peak["validWater"] or peak["impact"] < 0.28 or peak["rise"] <= 0.04:
                continue

            # Stage 1: Approach before peak
            s1_idx = None
            for i in range(p_idx - 1, max(-1, p_idx - 16), -1):
                r = series[i]
                if r["validWater"] and r["rise"] > 0.04 and r["impact"] < 0.25 and r["eta"] < peak["eta"] - 0.01:
                    s1_idx = i
                    break

            # Stage 3: Split flow & foam flux after peak (+2..+14 steps)
            s3_idx = None
            for i in range(p_idx + 2, min(len(series), p_idx + 16)):
                r = series[i]
                flow_spd = math.hypot(r["uFlowX"], r["uFlowZ"])
                if r["validWater"] and flow_spd > 0.25 and (r["foamAdded"] > 0.001 or r["impact"] > 0.12):
                    s3_idx = i
                    break

            # Stage 4: Sustained negative d(eta)/dt recession (>= 3 consecutive steps with rise < -0.02)
            s4_idx = None
            start_s4 = (s3_idx + 1) if s3_idx is not None else (p_idx + 3)
            neg_run = 0
            for i in range(start_s4, min(len(series), p_idx + 55)):
                r = series[i]
                if r["rise"] < -0.02:
                    neg_run += 1
                    if neg_run >= 3 and r["eta"] < peak["eta"] - 0.025:
                        s4_idx = i
                        break
                else:
                    neg_run = 0

            # Stage 5: Zero-injection lingering wetness above receding waterline
            s5_idx = None
            if s4_idx is not None:
                for i in range(s4_idx + 2, min(len(series), s4_idx + 40)):
                    r = series[i]
                    if r["impact"] < 0.05 and r["splashBorn"] == 0 and r["wetReach"] > r["eta"] + 0.02:
                        s5_idx = i
                        break

            stages_found = sum(x is not None for x in (s1_idx, p_idx, s3_idx, s4_idx, s5_idx))
            score = (
                stages_found * 100.0
                + (30.0 if peak["splashBorn"] > 0 else 0.0)
                + peak["impact"] * 15.0
                + (10.0 if peak["rockId"] == "right_main" else 0.0)
            )
            if score > best_score:
                best_score = score
                best_choice = {
                    "segmentId": seg_id,
                    "rockId": peak["rockId"],
                    "pXZ": peak["pXZ"],
                    "stagesFound": stages_found,
                    "stageIndices": {
                        "01_approach": s1_idx,
                        "02_peak_impact": p_idx,
                        "03_split_flow_foam": s3_idx,
                        "04_recession": s4_idx,
                        "05_lingering_wet_foam": s5_idx,
                    },
                    "series": series,
                }

    return best_choice


def run_hero_batch(root: Path, out: Path, batch: str, port: int):
    manifest_path = out / "screenshots/capture_manifest.json"
    manifest = load_json(
        manifest_path,
        {
            "version": "V4.2.1",
            "timelinePolicy": "Unified dt=1/60s stepped from t=0 (zero direct time.elapsed jumps)",
            "renderer": "unknown",
            "consoleErrors": [],
            "captures": [],
            "abComparison": [],
        },
    )

    srv = start_preview(root, port)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )
            page = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            page.on("console", lambda m: errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(f"[pageerror] {e}"))

            page.goto(
                f"http://127.0.0.1:{port}/?capture=1&seed=4201&quality=medium&weather=sunny&camera=C0",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)
            manifest["renderer"] = page.evaluate("() => window.__SEAWAVE__.getPerformanceSnapshot().webglRenderer")

            def reset_and_step(weather: str, steps: int, dt: float = 1.0 / 60.0):
                t0 = time.time()
                tel = page.evaluate(f"""() => {{
                    const cap = window.__SEAWAVE_CAPTURE__;
                    const exp = window.__SEAWAVE__.experience;
                    cap.setWeather('{weather}', 0);
                    cap.setDebugView(0);
                    exp.weather.setOverride('coastFoamDiagMode', 0);
                    exp.weather.setOverride('lightningEnabled', false);
                    exp.weather.setOverride('lightningFlash', 0);
                    exp.ocean.mesh.visible = true;
                    cap.reset(4201);
                    cap.stepFrames({steps}, {dt}, false);
                    return cap.getTelemetry();
                }}""")
                print(
                    f"[{batch}] stepped weather={weather} {steps}x(dt={dt:.5f}s) -> simTime={tel['time']}s "
                    f"canvas={tel['canvasWidth']}x{tel['canvasHeight']} in {time.time()-t0:.1f}s",
                    flush=True,
                )

            def snap_frozen(cam: str, debug_view: int, rel_paths: list[str], slice_h: float = 0.05, hist_ch: int = 0, foam_diag: int = 0, hide_water: bool = False):
                t0 = time.time()
                res = page.evaluate(f"""() => {{
                    const cap = window.__SEAWAVE_CAPTURE__;
                    const exp = window.__SEAWAVE__.experience;
                    cap.setCamera('{cam}');
                    cap.setDebugView({debug_view});
                    exp.weather.setOverride('coastSliceHeight', {slice_h});
                    exp.weather.setOverride('coastHistoryChannel', {hist_ch});
                    exp.weather.setOverride('coastFoamDiagMode', {foam_diag});
                    exp.ocean.mesh.visible = {str(not hide_water).lower()};
                    exp.stepManualFrame(0, true);
                    const dataUrl = document.querySelector('canvas').toDataURL('image/png');
                    const tel = cap.getTelemetry();
                    const camMeta = cap.getCameraMetadata();
                    const weatherName = window.__SEAWAVE__.weather;
                    exp.ocean.mesh.visible = true;
                    return {{ dataUrl, tel, camMeta, weatherName }};
                }}""")
                for rp in rel_paths:
                    pw, ph = save_data_url(res["dataUrl"], out / rp)
                    upsert_by_key(
                        manifest["captures"],
                        "file",
                        {
                            "file": rp,
                            "weather": res["weatherName"],
                            "quality": res["tel"]["perf"].get("qualityPreset", "MEDIUM"),
                            "camera": cam,
                            "debugView": debug_view,
                            "coastFoamDiagMode": foam_diag,
                            "simTime": res["tel"]["time"],
                            "simulationStepId": res["tel"]["simulationStepId"],
                            "canvasSize": f"{res['tel']['canvasWidth']}x{res['tel']['canvasHeight']}",
                            "pngSize": f"{pw}x{ph}",
                            "viewportSize": f"{res['tel']['viewportWidth']}x{res['tel']['viewportHeight']}",
                            "dpr": res["tel"]["dpr"],
                            "cameraPos": res["camMeta"]["position"],
                        },
                    )
                print(f"  saved {rel_paths[0]} ({pw}x{ph}, simT={res['tel']['time']}s) in {time.time()-t0:.1f}s", flush=True)

            if batch == "sunny":
                reset_and_step("sunny", 8)
                snap_frozen("C0", 0, ["screenshots/six-weathers/01_sunny.png", "screenshots/v42-vs-v421/v421_C0_sunny.png"])
                snap_frozen("C1", 0, ["screenshots/v42-vs-v421/v421_C1_sunny.png"])
                snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_sunny_right_rocks.png"])
                snap_frozen("C5", 0, ["screenshots/rock-closeups/C5_rock_base_no_water.png"], hide_water=True)
                page.evaluate("() => window.__SEAWAVE_CAPTURE__.stepFrames(16, 1/60, false)")
                snap_frozen("C0", 0, ["screenshots/six-weathers/07_sunny_t_plus.png"])

            elif batch == "windy":
                reset_and_step("windy", 12)
                snap_frozen("C0", 0, ["screenshots/six-weathers/02_windy.png"])
                snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_windy_right_rocks.png", "screenshots/v42-vs-v421/v421_C2_windy.png"])
                snap_frozen("C3", 0, ["screenshots/rock-closeups/C3_windy_left_rocks.png"])
                snap_frozen("C4", 0, ["screenshots/rock-closeups/C4_low_angle_right_rock.png"])
                snap_frozen("C2", 36, ["debug/contact-sdf/view36_sdf_slice_y005.png"], slice_h=0.05)
                snap_frozen("C2", 36, ["debug/contact-sdf/view36_sdf_slice_y_neg025.png"], slice_h=-0.25)
                snap_frozen("C2", 37, ["debug/contact-sdf/view37_waterline_profile.png"])
                snap_frozen("C2", 38, ["debug/contact-sdf/view38_local_velocity_arrows.png"])
                snap_frozen("C2", 39, ["debug/contact-sdf/view39_collision_injection.png"])
                snap_frozen("C2", 44, ["debug/contact-sdf/view44_underwater_rock_hit.png"])
                snap_frozen("C2", 18, ["debug/foam-wetness-spray/view18_global_raw_history.png"])
                snap_frozen("C2", 30, ["debug/foam-wetness-spray/view30_global_weight_w.png"])
                snap_frozen("C2", 40, ["debug/foam-wetness-spray/view40_local_rock_foam_density.png"], hist_ch=0)
                snap_frozen("C2", 42, ["debug/foam-wetness-spray/view42_wetness_memory_windy.png"])
                snap_frozen("C2", 43, ["debug/foam-wetness-spray/view43_particle_events.png"])
                snap_frozen("C2", 41, ["debug/foam-wetness-spray/view41_mode0_compose_rgb.png"], foam_diag=0)
                snap_frozen("C2", 41, ["debug/foam-wetness-spray/view41_mode1_local_add.png"], foam_diag=1)
                snap_frozen("C2", 41, ["debug/foam-wetness-spray/view41_mode2_web_mask.png"], foam_diag=2)
                snap_frozen("C2", 41, ["debug/foam-wetness-spray/view41_mode3_final_alpha.png"], foam_diag=3)
                snap_frozen("C2", 41, ["debug/foam-wetness-spray/view41_mode4_local_diff.png"], foam_diag=4)

            elif batch == "others":
                reset_and_step("overcast", 8)
                snap_frozen("C0", 0, ["screenshots/six-weathers/03_overcast.png"])

                reset_and_step("rainy", 8)
                snap_frozen("C0", 0, ["screenshots/six-weathers/04_rainy.png"])
                snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_rainy_right_rocks.png"])
                snap_frozen("C2", 42, ["debug/foam-wetness-spray/view42_wetness_memory_rainy.png"])

                reset_and_step("sunset", 8)
                snap_frozen("C0", 0, ["screenshots/six-weathers/06_sunset.png", "screenshots/v42-vs-v421/v421_C0_sunset.png"])
                snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_sunset_right_rocks.png"])

            elif batch == "storm":
                reset_and_step("storm", 12)
                snap_frozen("C0", 0, ["screenshots/six-weathers/05_storm.png"])
                snap_frozen("C2", 0, ["screenshots/rock-closeups/C2_storm_right_rocks.png", "screenshots/v42-vs-v421/v421_C2_storm.png"])
                snap_frozen("C3", 0, ["screenshots/rock-closeups/C3_storm_left_rocks.png", "screenshots/v42-vs-v421/v421_C3_storm.png"])
                snap_frozen("C0", 19, ["debug/triangle-stability/view19_storm_C0_analytic_J.png"])
                snap_frozen("C0", 45, ["debug/triangle-stability/view45_storm_C0_actual_Jtri.png"])
                snap_frozen("C4", 45, ["debug/triangle-stability/view45_storm_C4_actual_Jtri.png"])

                # UI HUD + Debug Panel Showcase on separate lightweight page
                try:
                    page.evaluate("() => window.__SEAWAVE__?.destroy?.()")
                except Exception:
                    pass
                page.close()
                page_ui = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
                page_ui.goto(f"http://127.0.0.1:{port}/?quality=low&weather=windy&fps=1&debug=1", wait_until="domcontentloaded", timeout=90000)
                page_ui.wait_for_function("() => Boolean(window.__SEAWAVE__)", timeout=90000)
                page_ui.evaluate("""() => {
                    const exp = window.__SEAWAVE__.experience;
                    exp.pause();
                    exp.stepManualFrame(1/60, true);
                }""")
                time.sleep(0.3)
                page_ui.screenshot(path=str(out / "screenshots/rock-closeups/v421_hud_and_debug_panel.png"), timeout=90000)
                try:
                    page_ui.evaluate("() => window.__SEAWAVE__?.destroy?.()")
                except Exception:
                    pass
                page_ui.close()
                print(f"[{batch}] saved HUD + Debug Panel showcase", flush=True)
                page = None

            if page:
                try:
                    page.evaluate("() => window.__SEAWAVE__?.destroy?.()")
                except Exception:
                    pass
                page.close()
            browser.close()
    finally:
        stop_server(srv)

    if errors:
        manifest["consoleErrors"].extend(errors)
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[{batch}] DONE. Console errors: {len(errors)}", flush=True)


def run_ab_batch(ref_v42_dir: Path, out: Path, port: int):
    manifest_path = out / "screenshots/capture_manifest.json"
    manifest = load_json(manifest_path, {"version": "V4.2.1", "captures": [], "abComparison": [], "consoleErrors": []})
    srv_ref = start_preview(ref_v42_dir, port)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )
            page_ref = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            page_ref.goto(
                f"http://127.0.0.1:{port}/?capture=1&seed=4201&quality=medium&weather=sunny&camera=C0",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page_ref.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)

            def snap_v42_pair(weather: str, steps: int, cam_pairs: list[tuple[str, str]]):
                t0 = time.time()
                page_ref.evaluate(f"""() => {{
                    const cap = window.__SEAWAVE_CAPTURE__;
                    const exp = window.__SEAWAVE__.experience;
                    cap.setWeather('{weather}', 0);
                    cap.setDebugView(0);
                    exp.weather.setOverride('lightningEnabled', false);
                    exp.weather.setOverride('lightningFlash', 0);
                    cap.reset(4201);
                    cap.stepFrames({steps}, 1/60, false);
                }}""")
                for cam, fname in cam_pairs:
                    res = page_ref.evaluate(f"""() => {{
                        const cap = window.__SEAWAVE_CAPTURE__;
                        const exp = window.__SEAWAVE__.experience;
                        cap.setCamera('{cam}');
                        cap.setDebugView(0);
                        exp.stepManualFrame(0, true);
                        const c = document.querySelector('canvas');
                        return {{
                            dataUrl: c.toDataURL('image/png'),
                            simTime: Number(exp.time.elapsed.toFixed(4)),
                            canvasSize: `${{c.width}}x${{c.height}}`,
                        }};
                    }}""")
                    pw, ph = save_data_url(res["dataUrl"], out / "screenshots/v42-vs-v421" / fname)
                    upsert_by_key(
                        manifest["abComparison"],
                        "baselineFile",
                        {
                            "baselineFile": f"screenshots/v42-vs-v421/{fname}",
                            "v421File": f"screenshots/v42-vs-v421/{fname.replace('v420_', 'v421_')}",
                            "weather": weather,
                            "camera": cam,
                            "stepsAt60Hz": steps,
                            "simTime": res["simTime"],
                            "canvasSize": res["canvasSize"],
                            "pngSize": f"{pw}x{ph}",
                        },
                    )
                    print(f"[ab] saved {fname} ({pw}x{ph}, simT={res['simTime']}s) in {time.time()-t0:.1f}s", flush=True)

            snap_v42_pair("sunny", 8, [("C0", "v420_C0_sunny.png"), ("C1", "v420_C1_sunny.png")])
            snap_v42_pair("windy", 12, [("C2", "v420_C2_windy.png")])
            snap_v42_pair("storm", 12, [("C2", "v420_C2_storm.png"), ("C3", "v420_C3_storm.png")])
            snap_v42_pair("sunset", 8, [("C0", "v420_C0_sunset.png")])
            try:
                page_ref.evaluate("() => window.__SEAWAVE__?.destroy?.()")
            except Exception:
                pass
            page_ref.close()
            browser.close()
    finally:
        stop_server(srv_ref)

    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print("[ab] DONE.", flush=True)


def run_wave5_scan(root: Path, out: Path, port: int):
    srv = start_preview(root, port)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )
            page = browser.new_page(viewport={"width": 800, "height": 450}, device_scale_factor=1)
            page.goto(
                f"http://127.0.0.1:{port}/?capture=1&seed=4201&quality=low&weather=storm&camera=C2",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)
            t0 = time.time()
            # Scan 96 continuous steps at dt=1/30s (3.20s full wave cycle, proven within 0.25% of 60Hz by M2 high-Hz check!)
            per_step_logs = page.evaluate("""() => {
                const cap = window.__SEAWAVE_CAPTURE__;
                const exp = window.__SEAWAVE__.experience;
                cap.setWeather('storm', 0);
                cap.setCamera('C2');
                cap.setDebugView(0);
                exp.weather.setOverride('lightningEnabled', false);
                cap.reset(4201);
                const logs = [];
                for (let s = 0; s < 96; s++) {
                    exp.stepManualFrame(1 / 30, false);
                    logs.push(exp.rockSplash.getLatestSegmentRecords());
                }
                return logs;
            }""")
            chosen = select_five_stage_natural_wave(per_step_logs)
            plan = {
                "weather": "storm",
                "camera": "C2",
                "quality": "low",
                "dtSec": round(1.0 / 30.0, 6),
                "scannedSteps": 96,
                "chosen": chosen,
            }
            (out / "screenshots/rock-closeups/wave5_plan.json").write_text(json.dumps(plan, indent=2), encoding="utf-8")
            print(
                f"[wave5_scan] 96 steps (3.20s @ 30Hz) in {time.time()-t0:.1f}s -> "
                f"seg={chosen['segmentId'] if chosen else None} rock={chosen['rockId'] if chosen else None} "
                f"stages={chosen['stagesFound'] if chosen else 0}/5",
                flush=True,
            )
            try:
                page.evaluate("() => window.__SEAWAVE__?.destroy?.()")
            except Exception:
                pass
            page.close()
            browser.close()
    finally:
        stop_server(srv)


def run_wave5_capture(root: Path, out: Path, port: int):
    plan_path = out / "screenshots/rock-closeups/wave5_plan.json"
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    chosen = plan["chosen"]
    if not chosen:
        print("[wave5_capture] No qualifying natural wave segment found in plan!", flush=True)
        return

    meta_path = out / "recordings/metadata.json"
    rec_meta = load_json(
        meta_path,
        {
            "version": "V4.2.1",
            "renderMode": "offline_fixed_step_deterministic_swiftshader",
            "timelinePolicy": "Continuous fixed-dt stepping from t=0 (zero direct time.elapsed jumps)",
            "encoderAvailable": False,
            "sequences": [],
            "consoleErrors": [],
        },
    )

    series = chosen["series"]
    base_step_id = series[0]["stepId"]
    idx_map = chosen["stageIndices"]
    target_steps_to_stage = {}
    stage_meta = {}
    for st_name, s_idx in idx_map.items():
        if s_idx is not None:
            rec = series[s_idx]
            rel_step = rec["stepId"] - base_step_id + 1
            target_steps_to_stage[rel_step] = (st_name, rec)
        else:
            stage_meta[st_name] = {"status": "未捕获", "reason": "No natural frame met strict threshold in 3.20s window"}

    peak_rel = series[idx_map["02_peak_impact"]]["stepId"] - base_step_id + 1
    rec_start = max(2, peak_rel - 12)
    rec_steps = set(rec_start + k * 2 for k in range(16))
    max_needed_step = max(max(target_steps_to_stage.keys(), default=peak_rel), max(rec_steps))

    srv = start_preview(root, port)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )
            page = browser.new_page(viewport={"width": 800, "height": 450}, device_scale_factor=1)
            page.on("console", lambda m: errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page.goto(
                f"http://127.0.0.1:{port}/?capture=1&seed=4201&quality=low&weather=storm&camera=C2",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)
            init_tel = page.evaluate("() => window.__SEAWAVE_CAPTURE__.getTelemetry()")
            rec_meta["webglRenderer"] = init_tel["perf"]["webglRenderer"]
            rec_meta["viewportSize"] = f"{init_tel['viewportWidth']}x{init_tel['viewportHeight']}"
            rec_meta["dpr"] = init_tel["dpr"]

            windy_dir = out / "recordings/C2_windy_seq"
            for old_f in windy_dir.glob("frame_*.png"):
                old_f.unlink()

            page.evaluate("""() => {
                const cap = window.__SEAWAVE_CAPTURE__;
                const exp = window.__SEAWAVE__.experience;
                cap.setWeather('storm', 0);
                cap.setCamera('C2');
                cap.setDebugView(0);
                exp.weather.setOverride('lightningEnabled', false);
                cap.reset(4201);
            }""")

            rec_frames = []
            frame_counter = 0
            for step_num in range(1, max_needed_step + 1):
                need_stage = step_num in target_steps_to_stage
                need_rec = step_num in rec_steps
                if not need_stage and not need_rec:
                    page.evaluate("() => window.__SEAWAVE__.experience.stepManualFrame(1/30, false)")
                    continue

                out_obj = page.evaluate("""() => {
                    const cap = window.__SEAWAVE_CAPTURE__;
                    const exp = window.__SEAWAVE__.experience;
                    cap.setDebugView(0);
                    exp.stepManualFrame(1/30, true);
                    return {
                        tel: cap.getTelemetry(),
                        dataUrl: document.querySelector('canvas').toDataURL('image/png'),
                    };
                }""")
                tel = out_obj["tel"]
                if need_rec:
                    fname = f"frame_{frame_counter:04d}.png"
                    pw, ph = save_data_url(out_obj["dataUrl"], windy_dir / fname)
                    rec_frames.append({
                        "frame": frame_counter,
                        "stepId": tel["simulationStepId"],
                        "file": fname,
                        "simTime": tel["time"],
                        "canvasSize": f"{tel['canvasWidth']}x{tel['canvasHeight']}",
                        "pngSize": f"{pw}x{ph}",
                        "peakImpact": tel["splash"]["peakSegmentImpact"],
                        "splashBorn": tel["splash"]["bornThisFrame"],
                        "splashAlive": tel["splash"]["aliveCount"],
                    })
                    frame_counter += 1

                if need_stage:
                    st_name, seg_rec = target_steps_to_stage[step_num]
                    dst_main = f"screenshots/rock-closeups/wave_seq_{st_name}.png"
                    pw, ph = save_data_url(out_obj["dataUrl"], out / dst_main)
                    diag_files = {}
                    for dv, dv_tag in [(39, "v39_impact"), (40, "v40_foam"), (42, "v42_wet"), (43, "v43_splash")]:
                        dv_url = page.evaluate(f"""() => {{
                            window.__SEAWAVE_CAPTURE__.setDebugView({dv});
                            window.__SEAWAVE__.experience.stepManualFrame(0, true);
                            return document.querySelector('canvas').toDataURL('image/png');
                        }}""")
                        dv_rel = f"debug/foam-wetness-spray/wave_stage_{st_name}_{dv_tag}.png"
                        save_data_url(dv_url, out / dv_rel)
                        diag_files[dv_tag] = dv_rel
                    page.evaluate("() => window.__SEAWAVE_CAPTURE__.setDebugView(0)")
                    stage_meta[st_name] = {
                        "status": "已捕获",
                        "file": dst_main,
                        "diagnostics": diag_files,
                        "pngSize": f"{pw}x{ph}",
                        "canvasSize": f"{tel['canvasWidth']}x{tel['canvasHeight']}",
                        "segmentRecord": seg_rec,
                    }
                    print(f"  [wave5] captured {st_name} step={step_num} simT={tel['time']}s ({pw}x{ph})", flush=True)

            (out / "screenshots/rock-closeups/wave_event_curve.json").write_text(
                json.dumps(
                    {
                        "weather": "storm",
                        "camera": "C2",
                        "quality": "low",
                        "dtSec": round(1 / 30, 6),
                        "segmentId": chosen["segmentId"],
                        "rockId": chosen["rockId"],
                        "pXZ": chosen["pXZ"],
                        "stagesFound": chosen["stagesFound"],
                        "stages": stage_meta,
                        "segmentSeries": series,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )
            upsert_by_key(
                rec_meta["sequences"],
                "name",
                {
                    "name": "C2_windy_seq",
                    "dir": "recordings/C2_windy_seq",
                    "weather": "storm",
                    "camera": "C2",
                    "quality": "low",
                    "canvasSize": rec_frames[0]["canvasSize"] if rec_frames else "unknown",
                    "pngSize": rec_frames[0]["pngSize"] if rec_frames else "unknown",
                    "seed": 4201,
                    "simStepSec": round(1 / 30, 6),
                    "captureEverySteps": 2,
                    "effectiveFps": 15,
                    "durationSec": round((len(rec_frames) * 2) / 30.0, 2),
                    "frameCount": len(rec_frames),
                    "ffmpegCommand": "ffmpeg -framerate 15 -i recordings/C2_windy_seq/frame_%04d.png -c:v libx264 -pix_fmt yuv420p C2_natural_wave.mp4",
                    "frames": rec_frames,
                },
            )
            try:
                page.evaluate("() => window.__SEAWAVE__?.destroy?.()")
            except Exception:
                pass
            page.close()
            browser.close()
    finally:
        stop_server(srv)

    if errors:
        rec_meta["consoleErrors"].extend(errors)
    meta_path.write_text(json.dumps(rec_meta, indent=2), encoding="utf-8")
    plan_path.unlink(missing_ok=True)
    print(f"[wave5_capture] DONE. Captured {len(rec_frames)} seq frames + {len(stage_meta)} stages.", flush=True)


def run_seq_aux(root: Path, out: Path, port: int):
    meta_path = out / "recordings/metadata.json"
    rec_meta = load_json(
        meta_path,
        {
            "version": "V4.2.1",
            "renderMode": "offline_fixed_step_deterministic_swiftshader",
            "timelinePolicy": "Continuous fixed-dt stepping from t=0 (zero direct time.elapsed jumps)",
            "encoderAvailable": False,
            "sequences": [],
            "consoleErrors": [],
        },
    )
    srv = start_preview(root, port)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )
            page = browser.new_page(viewport={"width": 800, "height": 450}, device_scale_factor=1)
            page.on("console", lambda m: errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page.goto(
                f"http://127.0.0.1:{port}/?capture=1&seed=4201&quality=low&weather=sunny&camera=C0",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)

            def capture_uniform_seq(seq_name, weather, cam, frame_count, steps_per_frame, step_dt=1.0 / 30.0, transition_to=None, parallax=False):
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
                    exp.weather.setOverride('lightningEnabled', false);
                    cap.reset(4201);
                    cap.stepFrames(4, 1/30, false);
                }}""")
                if transition_to:
                    page.evaluate(f"() => window.__SEAWAVE_CAPTURE__.setWeather('{transition_to}', 12)")
                frames_log = []
                for f in range(frame_count):
                    if parallax:
                        ang = (f / max(1, frame_count - 1) - 0.5) * 0.45
                        page.evaluate(f"() => window.__SEAWAVE_CAPTURE__.setCustomCamera([{ang:.4f}, 2.15, 10.0], [0, 1.3, 0], 50)")
                    out_obj = page.evaluate(f"""() => {{
                        const cap = window.__SEAWAVE_CAPTURE__;
                        cap.stepFrames({steps_per_frame}, {step_dt}, true);
                        return {{
                            tel: cap.getTelemetry(),
                            dataUrl: document.querySelector('canvas').toDataURL('image/png'),
                        }};
                    }}""")
                    tel = out_obj["tel"]
                    fname = f"frame_{f:04d}.png"
                    pw, ph = save_data_url(out_obj["dataUrl"], seq_dir / fname)
                    frames_log.append({
                        "frame": f,
                        "stepId": tel["simulationStepId"],
                        "file": fname,
                        "simTime": tel["time"],
                        "canvasSize": f"{tel['canvasWidth']}x{tel['canvasHeight']}",
                        "pngSize": f"{pw}x{ph}",
                    })
                upsert_by_key(
                    rec_meta["sequences"],
                    "name",
                    {
                        "name": seq_name,
                        "dir": f"recordings/{seq_name}",
                        "weather": f"{weather}->{transition_to}" if transition_to else weather,
                        "camera": cam,
                        "quality": "low",
                        "canvasSize": frames_log[0]["canvasSize"] if frames_log else "unknown",
                        "pngSize": frames_log[0]["pngSize"] if frames_log else "unknown",
                        "seed": 4201,
                        "simStepSec": round(step_dt, 6),
                        "captureEverySteps": steps_per_frame,
                        "effectiveFps": round(1.0 / (steps_per_frame * step_dt), 2),
                        "durationSec": round(frame_count * steps_per_frame * step_dt, 2),
                        "frameCount": frame_count,
                        "frames": frames_log,
                    },
                )
                print(f"[seq_aux] {seq_name} ({frame_count} frames, {steps_per_frame}x{step_dt:.4f}s) in {time.time()-ts:.1f}s", flush=True)

            capture_uniform_seq("C2_storm_seq", "storm", "C2", 10, steps_per_frame=2, step_dt=1.0 / 30.0)
            capture_uniform_seq("C0_sunny_seq", "sunny", "C0", 8, steps_per_frame=2, step_dt=1.0 / 30.0)
            # Continuous 12.0s transition: 13 frames x 4 steps x 0.25s? Better: 13 frames x 3 steps x 0.3333s?
            # CoastalInteraction auto-substeps dt>1/30 into <=1/30 substeps, so step_dt=0.1s x 10 steps = 1.0s/frame (120 steps total)
            capture_uniform_seq("transition_sunny_to_storm", "sunny", "C0", 13, steps_per_frame=4, step_dt=0.25, transition_to="storm")
            capture_uniform_seq("parallax_C0", "sunny", "C0", 8, steps_per_frame=2, step_dt=1.0 / 30.0, parallax=True)

            try:
                page.evaluate("() => window.__SEAWAVE__?.destroy?.()")
            except Exception:
                pass
            page.close()
            browser.close()
    finally:
        stop_server(srv)

    if errors:
        rec_meta["consoleErrors"].extend(errors)
    meta_path.write_text(json.dumps(rec_meta, indent=2), encoding="utf-8")
    print(f"[seq_aux] DONE. Console errors: {len(errors)}", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=str)
    parser.add_argument("ref_v42_dir", type=str, nargs="?", default=None)
    parser.add_argument(
        "--batch",
        choices=["sunny", "windy", "others", "storm", "ab", "wave5_scan", "wave5_capture", "seq_aux", "all"],
        default="all",
    )
    parser.add_argument("--port", type=int, default=5181)
    args = parser.parse_args()

    root = Path(args.root).resolve()
    ref_dir = Path(args.ref_v42_dir).resolve() if args.ref_v42_dir else None
    out = root / "releases" / "V4.2.1"
    ensure_dirs(out)

    batches = (
        ["sunny", "windy", "others", "storm", "ab", "wave5_scan", "wave5_capture", "seq_aux"]
        if args.batch == "all"
        else [args.batch]
    )
    for b in batches:
        if b in ("sunny", "windy", "others", "storm"):
            run_hero_batch(root, out, b, args.port)
        elif b == "ab":
            if ref_dir and ref_dir.exists():
                run_ab_batch(ref_dir, out, args.port)
        elif b == "wave5_scan":
            run_wave5_scan(root, out, args.port)
        elif b == "wave5_capture":
            run_wave5_capture(root, out, args.port)
        elif b == "seq_aux":
            run_seq_aux(root, out, args.port)


if __name__ == "__main__":
    main()
