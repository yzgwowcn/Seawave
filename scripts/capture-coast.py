#!/usr/bin/env python3
"""
Seawave V4.2 Deterministic Coastal Capture CLI (invoked via `npm run capture:coast`).
Example:
  npm run capture:coast -- --seed 4201 --weather windy --camera C2 --fps 30 --seconds 20
"""
import argparse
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


def main():
    parser = argparse.ArgumentParser(description="Capture deterministic Seawave V4.2 frames")
    parser.add_argument("--seed", type=int, default=4201)
    parser.add_argument("--weather", type=str, default="windy")
    parser.add_argument("--quality", type=str, default="high")
    parser.add_argument("--camera", type=str, default="C2")
    parser.add_argument("--fps", type=int, default=30)
    parser.add_argument("--seconds", type=float, default=20.0)
    parser.add_argument("--warmup", type=float, default=4.0)
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--height", type=int, default=720)
    parser.add_argument("--debug-view", type=int, default=0)
    parser.add_argument("--out", type=str, default="captures/coast_seq")
    parser.add_argument("--port", type=int, default=5179)
    args = parser.parse_args()

    root = Path.cwd()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    srv = subprocess.Popen(
        [
            "node",
            "node_modules/vite/bin/vite.js",
            "preview",
            "--host",
            "127.0.0.1",
            "--port",
            str(args.port),
            "--strictPort",
        ],
        cwd=str(root),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        preexec_fn=os.setsid,
    )
    time.sleep(1.5)

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )
            page = browser.new_page(
                viewport={"width": args.width, "height": args.height},
                device_scale_factor=1,
            )
            url = (
                f"http://127.0.0.1:{args.port}/"
                f"?capture=1&seed={args.seed}&weather={args.weather}"
                f"&quality={args.quality}&camera={args.camera}&debugView={args.debug_view}"
            )
            import base64
            page.goto(url, wait_until="domcontentloaded", timeout=90000)
            page.wait_for_function("() => Boolean(window.__SEAWAVE_CAPTURE__)", timeout=90000)

            sim_dt = 1.0 / 60.0
            sub_steps = max(1, round(60.0 / max(1, args.fps)))
            warmup_steps = max(1, round(args.warmup / sim_dt))
            total_frames = max(1, round(args.seconds * args.fps))

            page.evaluate(f"() => window.__SEAWAVE_CAPTURE__.stepFrames({warmup_steps}, {sim_dt}, false)")
            cam_meta = page.evaluate("() => window.__SEAWAVE_CAPTURE__.getCameraMetadata()")
            telemetry_log = []

            for f in range(total_frames):
                out_obj = page.evaluate(f"""() => {{
                    if ({sub_steps} > 1) window.__SEAWAVE_CAPTURE__.stepFrames({sub_steps - 1}, {sim_dt}, false);
                    window.__SEAWAVE_CAPTURE__.stepFrames(1, {sim_dt}, true);
                    const tel = window.__SEAWAVE_CAPTURE__.getTelemetry();
                    const dataUrl = document.querySelector('canvas').toDataURL('image/png');
                    return {{ tel, dataUrl }};
                }}""")
                tel = out_obj["tel"]
                frame_name = f"frame_{f:04d}.png"
                b64 = out_obj["dataUrl"].split(",", 1)[1]
                import struct
                raw_png = base64.b64decode(b64)
                (out_dir / frame_name).write_bytes(raw_png)
                pw, ph = struct.unpack(">II", raw_png[16:24]) if len(raw_png) >= 24 else (0, 0)
                telemetry_log.append({
                    "frame": f,
                    "stepId": tel["simulationStepId"],
                    "file": frame_name,
                    "simTime": tel["time"],
                    "canvasSize": f"{tel['canvasWidth']}x{tel['canvasHeight']}",
                    "pngSize": f"{pw}x{ph}",
                    "splashBorn": tel["splash"]["bornThisFrame"],
                    "splashAlive": tel["splash"]["aliveCount"],
                    "peakImpact": tel["splash"]["peakSegmentImpact"],
                    "peakEta": tel["splash"]["peakSegmentEta"],
                })

            perf = page.evaluate("() => window.__SEAWAVE__.getPerformanceSnapshot()")
            last_tel = telemetry_log[-1] if telemetry_log else {}
            meta = {
                "version": "V4.2.1",
                "renderMode": "offline_fixed_step_deterministic",
                "webglRenderer": perf["webglRenderer"],
                "seed": args.seed,
                "weather": args.weather,
                "quality": args.quality,
                "camera": args.camera,
                "cameraMatrix": cam_meta,
                "viewportSize": f"{args.width}x{args.height}",
                "canvasSize": last_tel.get("canvasSize", f"{args.width}x{args.height}"),
                "pngSize": last_tel.get("pngSize", f"{args.width}x{args.height}"),
                "dpr": 1,
                "targetFps": args.fps,
                "simStepSec": sim_dt,
                "warmupSeconds": args.warmup,
                "capturedSeconds": args.seconds,
                "frameCount": total_frames,
                "debugView": args.debug_view,
                "ffmpegCommand": f"ffmpeg -framerate {args.fps} -i frame_%04d.png -c:v libx264 -pix_fmt yuv420p output.mp4",
                "telemetry": telemetry_log,
            }
            (out_dir / "metadata.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
            print(f"Captured {total_frames} frames -> {out_dir}")
            browser.close()
    finally:
        if srv.poll() is None:
            os.killpg(os.getpgid(srv.pid), signal.SIGTERM)


if __name__ == "__main__":
    main()
