#!/usr/bin/env python3
"""
Seawave Real WebGL2 Headless Browser Integration Verification Suite.
Invoked automatically by `npm run test:coast` (unless --unit-only is passed).
Set PYTHON and SEAWAVE_BROWSER to Python and Chromium/Edge executables for a
native GPU run. With no browser override, use Linux Chrome with SwiftShader.
Covers:
- A01: Normal HTTP build, Vercel preview directory (/preview.html, /version.json), & offline file:// standalone HTML
- A04 + M2 High-Hz: Calm still water, directional pulse reversal, e^-1 decay, & 30/60/120 Hz constant-ramp rise/injection invariance
- A06 + M2 Sync: Unified GPU segment event -> RockSplash sync across High (FFT), Medium, Low (sync & live async PBO), calm/rain/overtop zero-birth
- M2 Freeze-Frame: dt=0 invariance across 10x debug view switches (39/40/42/43/41/0) with identical RT checksums & event counts
- M2 Benchmark Restore: Camera preset C2 & weather overrides restored on BOTH cancel and normal completion
- A07: Storm actual GPU triangle folding audit over 201 timestamps (20s @ 0.1s) + fine 0.02s scan around worst timestamp
- A09: 10x quality tier switching & weather transition resource leak stability
- A10 + M3 RGBA8: ?forceNoFloatRT=1 encoded fallback + zero-plateau IGN stochastic dithering decay across 30/60/120 Hz & densities 0.2/0.5/0.85
"""
import json
import math
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1]).resolve()
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
PORT = 5178

BROWSER_PATH = os.environ.get("SEAWAVE_BROWSER")
CHROME_ARGS = ["--enable-gpu"] if BROWSER_PATH else [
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
        stdout=subprocess.DEVNULL,
        stderr=sys.stderr,
    )
    try:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if srv.poll() is not None:
                raise RuntimeError(f"Vite preview exited with code {srv.returncode}")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                    return srv
            except OSError:
                time.sleep(0.1)
        raise TimeoutError(f"Vite preview did not start on port {port}")
    except BaseException:
        stop_server(srv)
        raise


def stop_server(srv):
    if srv and srv.poll() is None:
        # The direct child is Node running Vite, with no npm or shell wrapper.
        srv.terminate()
        try:
            srv.wait(timeout=5)
        except subprocess.TimeoutExpired:
            srv.kill()
            srv.wait()


def main():
    srv = start_preview(ROOT, PORT)
    results = {
        "version": "V" + VERSION,
        "mode": "real_webgl2_headless_chromium" if BROWSER_PATH else "real_webgl2_headless_chrome",
        "browser": Path(BROWSER_PATH or "/usr/bin/google-chrome").name,
        "gpuSelection": "browser-default" if BROWSER_PATH else "swiftshader",
        "renderer": "unknown",
        "checks": {},
    }

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path=BROWSER_PATH or "/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )

            # ------------------------------------------------------------------
            # Check 1 (A01 + A13 local): HTTP build + /preview.html + Offline standalone file://
            # ------------------------------------------------------------------
            preview_errors = []
            preview_404s = []
            page_prev = browser.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            page_prev.on("console", lambda m: preview_errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page_prev.on("pageerror", lambda e: preview_errors.append(f"[pageerror] {e}"))
            page_prev.on("response", lambda r: preview_404s.append(f"{r.status} {r.url}") if r.status >= 400 else None)
            page_prev.goto(f"http://127.0.0.1:{PORT}/preview.html", wait_until="networkidle", timeout=45000)
            prev_info = page_prev.evaluate("""async () => {
                const links = Array.from(document.querySelectorAll('a[href]')).map(a => a.getAttribute('href'));
                const vRes = await fetch('/version.json');
                const versionJson = vRes.ok ? await vRes.json() : null;
                return { linkCount: links.length, versionJson };
            }""")
            page_prev.close()

            page = browser.new_page(viewport={"width": 960, "height": 540}, device_scale_factor=1)
            http_errors = []
            page.on("console", lambda m: http_errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: http_errors.append(f"[pageerror] {e}"))

            page.goto(f"http://127.0.0.1:{PORT}/?quality=medium&weather=sunny&capture=1&camera=C0&seed=4201", wait_until="domcontentloaded")
            page.wait_for_function("() => Boolean(window.__SEAWAVE__ && window.__SEAWAVE_CAPTURE__)", timeout=45000)
            snap_http_and_luma = page.evaluate("""() => {
                window.__SEAWAVE_CAPTURE__.stepFrames(3, 1/60, true);
                const tel = window.__SEAWAVE_CAPTURE__.getTelemetry();
                const c = document.querySelector('canvas');
                const tmp = document.createElement('canvas');
                tmp.width = 16; tmp.height = 16;
                const ctx = tmp.getContext('2d');
                ctx.drawImage(c, 0, 0, 16, 16);
                const d = ctx.getImageData(0, 0, 16, 16).data;
                let sum = 0;
                for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i+1] + d[i+2];
                return {
                    snap: tel.perf,
                    canvasWidth: tel.canvasWidth,
                    canvasHeight: tel.canvasHeight,
                    meanLuma: sum / (16 * 16 * 3),
                };
            }""")
            results["renderer"] = snap_http_and_luma["snap"]["webglRenderer"]
            non_black_http = snap_http_and_luma["meanLuma"]

            # Standalone offline file:// test (abort all external http/https requests + ensure 0 /preview.html links!)
            standalone_file = ROOT / "dist-standalone" / "index.html"
            offline_errors = []
            blocked_ext = []
            page_off = browser.new_page(viewport={"width": 640, "height": 360}, device_scale_factor=1)
            page_off.route("**/*", lambda route: (
                blocked_ext.append(route.request.url) or route.abort()
                if route.request.url.startswith(("http://", "https://"))
                else route.continue_()
            ))
            page_off.on("console", lambda m: offline_errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page_off.on("pageerror", lambda e: offline_errors.append(f"[pageerror] {e}"))
            page_off.goto(standalone_file.as_uri() + "?quality=low&weather=sunny&capture=1&camera=C0", wait_until="domcontentloaded", timeout=90000)
            page_off.wait_for_function("() => Boolean(window.__SEAWAVE__ && window.__SEAWAVE_CAPTURE__)", timeout=60000)
            off_info = page_off.evaluate("""() => {
                window.__SEAWAVE_CAPTURE__.stepFrames(2, 1/60, true);
                const c = document.querySelector('canvas');
                const tmp = document.createElement('canvas');
                tmp.width = 16; tmp.height = 16;
                const ctx = tmp.getContext('2d');
                ctx.drawImage(c, 0, 0, 16, 16);
                const d = ctx.getImageData(0, 0, 16, 16).data;
                let sum = 0;
                for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i+1] + d[i+2];
                const previewLinks = document.querySelectorAll('a[href*="preview.html"]').length;
                return { meanLuma: sum / (16 * 16 * 3), previewLinks };
            }""")
            # This page actually initialized at Low. Inspect the generated render
            # target textures after switching, not the requested quality profile.
            fft_switch = page_off.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                const initialTier = exp.quality.currentTier;
                const initialFft = exp.ocean.spectrum.fftEnabled;
                sw.setQuality('high');
                exp.stepManualFrame(1 / 60, false);
                exp.stepManualFrame(1 / 60, false);
                const spectrum = exp.ocean.spectrum;
                const sizes = {};
                for (const key of ['dispTex0', 'dispTex1', 'prevDispTex0', 'prevDispTex1', 'slopeTex0', 'slopeTex1']) {
                    const { width, height } = spectrum[key].image;
                    sizes[key] = [width, height];
                }
                return { initialTier, initialFft, tier: exp.quality.currentTier, fftEnabled: spectrum.fftEnabled, sizes };
            }""")
            page_off.close()

            results["checks"]["A01_http_preview_and_offline_standalone"] = {
                "passed": (
                    len(http_errors) == 0
                    and len(preview_errors) == 0
                    and len(preview_404s) == 0
                    and prev_info["linkCount"] >= 10
                    and (prev_info["versionJson"] or {}).get("version") == VERSION
                    and len(offline_errors) == 0
                    and len(blocked_ext) == 0
                    and off_info["previewLinks"] == 0
                    and non_black_http > 10
                    and off_info["meanLuma"] > 10
                ),
                "httpErrors": http_errors,
                "previewErrors": preview_errors,
                "preview404s": preview_404s,
                "previewLinkCount": prev_info["linkCount"],
                "versionJson": prev_info["versionJson"],
                "offlineErrors": offline_errors,
                "externalRequestsBlocked": blocked_ext,
                "offlinePreviewLinkCount": off_info["previewLinks"],
                "httpCanvasSize": f"{snap_http_and_luma['canvasWidth']}x{snap_http_and_luma['canvasHeight']}",
                "httpMeanLuma": round(non_black_http, 2),
                "offlineMeanLuma": round(off_info["meanLuma"], 2),
            }

            # ------------------------------------------------------------------
            # Check 2 (A04 + M2 High-Hz): Calm Still Water, Directional Pulse,
            # Exponential Decay (e^-1), & 30/60/120 Hz Constant-Ramp Invariance
            # ------------------------------------------------------------------
            a04_res = page.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                const ci = exp.coastalInteraction;
                const ren = exp.renderer.instance;

                // 1) Calm still water (zero waves, zero wind) for 10s -> ZERO impact, foam, splash
                sw.setQuality('low');
                exp.weather.setWeather('sunny', { duration: 0 });
                exp.weather.setOverride('windSpeed', 0.0);
                exp.weather.setOverride('waveHeight', 0.0);
                exp.weather.setOverride('enableMacroWave', false);
                exp.weather.setOverride('rainIntensity', 0.0);
                exp.clearAllCoastalHistory();
                ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 0, speed: 0, eta: -0.05, rise: 0 });
                exp.rockSplash.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 0, speed: 0, eta: -0.05, rise: 0 });

                for (let i = 0; i < 60; i++) {
                    exp.stepManualFrame(1 / 6, false);
                }
                const calmFlow = ci.readRenderTargetForTest(ren, 'flowImpact');
                const calmFoam = ci.readRenderTargetForTest(ren, 'rockFoam');
                let calmMaxImpact = 0;
                let calmMaxFoam = 0;
                for (let i = 0; i < calmFlow.data.length; i += 4) {
                    if (calmFlow.data[i + 2] > calmMaxImpact) calmMaxImpact = calmFlow.data[i + 2];
                    if (calmFoam.data[i] > calmMaxFoam) calmMaxFoam = calmFoam.data[i];
                }
                const calmSplashBorn = exp.rockSplash.telemetry.totalBorn;

                // 2) Rain-only zero-flow test -> 0 rock splash births
                exp.weather.setOverride('rainIntensity', 1.0);
                exp.rockSplash.reset(4201);
                for (let i = 0; i < 30; i++) {
                    exp.stepManualFrame(1 / 30, false);
                }
                const rainOnlySplashBorn = exp.rockSplash.telemetry.totalBorn;
                exp.weather.setOverride('rainIntensity', 0.0);

                // 3) Overtopped rock (eta = +1.35m, well above all crowns) -> 0 rock splash births!
                exp.clearAllCoastalHistory();
                ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 1.0, speed: 1.8, eta: 1.35, rise: 0.45 });
                exp.rockSplash.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 1.0, speed: 1.8, eta: 1.35, rise: 0.45 });
                for (let i = 0; i < 8; i++) exp.stepManualFrame(1 / 60, false);
                const overtopSplashBorn = exp.rockSplash.telemetry.totalBorn;

                // 4) Directional pulse +Z then reversed -Z around Right Main Rock (7.4, -0.4)
                function measureNorthSouthImpact(dirZ) {
                    exp.clearAllCoastalHistory();
                    ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ, speed: 1.8, eta: 0.02, rise: 0.45 });
                    exp.rockSplash.setSyntheticPulse({ enabled: true, dirX: 0, dirZ, speed: 1.8, eta: 0.02, rise: 0.45 });
                    exp.stepManualFrame(1 / 60, false); // cold start
                    exp.stepManualFrame(1 / 60, false); // active pulse
                    const flow = ci.readRenderTargetForTest(ren, 'flowImpact');
                    let seaSideSum = 0;
                    let shoreSideSum = 0;
                    for (let iz = 0; iz < flow.height; iz++) {
                        const wz = -7.0 + ((iz + 0.5) / flow.height) * 16.0;
                        if (Math.abs(wz - (-0.4)) > 2.6) continue;
                        for (let ix = 0; ix < flow.width; ix++) {
                            const wx = -12.0 + ((ix + 0.5) / flow.width) * 24.0;
                            if (Math.abs(wx - 7.4) > 2.6) continue;
                            const imp = flow.data[(iz * flow.width + ix) * 4 + 2];
                            if (wz < -0.4) seaSideSum += imp;
                            else shoreSideSum += imp;
                        }
                    }
                    return { seaSideSum, shoreSideSum, splashBorn: exp.rockSplash.telemetry.totalBorn };
                }
                const fwdPulse = measureNorthSouthImpact(1.0);
                const revPulse = measureNorthSouthImpact(-1.0);

                // 5) Pure exponential decay verification (e^-1 +- 0.03)
                const tau = 3.4;
                exp.weather.setOverride('coastFoamLifetime', tau);
                exp.weather.setOverride('pauseFoamInjection', true);
                ci.setDisableDiffusionForTest(true);
                ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 0, speed: 0, eta: 0.0, rise: 0 });
                exp.rockSplash.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 0, speed: 0, eta: 0.0, rise: 0 });
                exp.clearAllCoastalHistory();
                exp.stepManualFrame(1 / 60, false);
                ci.injectSyntheticFoamSpot(ren, 0.0, 0.0, 1.2, 0.8);
                const beforeDecay = ci.readRenderTargetForTest(ren, 'rockFoam');
                const cx = Math.floor(((0.0 - (-12.0)) / 24.0) * beforeDecay.width);
                const cz = Math.floor(((0.0 - (-7.0)) / 16.0) * beforeDecay.height);
                const d0 = beforeDecay.data[(cz * beforeDecay.width + cx) * 4];
                const decaySteps = Math.round(tau * 60);
                for (let i = 0; i < decaySteps; i++) {
                    exp.stepManualFrame(1 / 60, false);
                }
                const afterDecay = ci.readRenderTargetForTest(ren, 'rockFoam');
                const d1 = afterDecay.data[(cz * afterDecay.width + cx) * 4];
                const decayRatio = d0 > 0.01 ? d1 / d0 : 0;

                // 6) Section 3.2 High-Hz Constant-Ramp Invariance across 30 / 60 / 120 Hz!
                //    Linear ramp eta(t) = -0.18 + 0.50 * t over 0.40s with rise=-999 (dynamic GPU Pass 1.5!)
                ci.setDisableDiffusionForTest(false);
                exp.weather.setOverride('pauseFoamInjection', false);
                function runConstantRamp(hz) {
                    exp.clearAllCoastalHistory();
                    const dt = 1 / hz;
                    const dur = 0.40;
                    const steps = Math.round(dur * hz);
                    // Init at t=0, eta=-0.18
                    ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 1.0, speed: 1.6, eta: -0.18, rise: -999 });
                    exp.stepManualFrame(dt, false);
                    for (let s = 1; s <= steps; s++) {
                        const eta = -0.18 + 0.50 * (s * dt);
                        ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 1.0, speed: 1.6, eta, rise: -999 });
                        exp.stepManualFrame(dt, false);
                    }
                    const riseTex = ci.readRenderTargetForTest(ren, 'rise');
                    const foamTex = ci.readRenderTargetForTest(ren, 'rockFoam');
                    // Sample filtered rise at open water center (0, 0)
                    const rx = Math.floor(riseTex.width * 0.5);
                    const rz = Math.floor(riseTex.height * 0.5);
                    const filteredRise = riseTex.data[(rz * riseTex.width + rx) * 4];
                    let foamSum = 0;
                    for (let i = 0; i < foamTex.data.length; i += 4) foamSum += foamTex.data[i];
                    return {
                        hz,
                        filteredRise: Number(filteredRise.toFixed(4)),
                        foamSum: Number(foamSum.toFixed(2)),
                    };
                }
                const ramp30 = runConstantRamp(30);
                const ramp60 = runConstantRamp(60);
                const ramp120 = runConstantRamp(120);
                const riseMaxDevPct = Math.max(
                    Math.abs(ramp30.filteredRise - ramp60.filteredRise) / Math.max(0.01, ramp60.filteredRise),
                    Math.abs(ramp120.filteredRise - ramp60.filteredRise) / Math.max(0.01, ramp60.filteredRise)
                ) * 100;
                const foamMaxDevPct = Math.max(
                    Math.abs(ramp30.foamSum - ramp60.foamSum) / Math.max(0.01, ramp60.foamSum),
                    Math.abs(ramp120.foamSum - ramp60.foamSum) / Math.max(0.01, ramp60.foamSum)
                ) * 100;

                // Restore normal live wave mode
                ci.setSyntheticPulse({ enabled: false });
                exp.rockSplash.setSyntheticPulse(null);
                exp.weather.setOverride('enableMacroWave', true);
                exp.weather.setOverride('pauseFoamInjection', false);

                return {
                    calmMaxImpact,
                    calmMaxFoam,
                    calmSplashBorn,
                    rainOnlySplashBorn,
                    overtopSplashBorn,
                    fwdPulse,
                    revPulse,
                    decayStart: Number(d0.toFixed(4)),
                    decayAfterTau: Number(d1.toFixed(4)),
                    decayRatio: Number(decayRatio.toFixed(4)),
                    expectedDecayRatio: Number(Math.exp(-1).toFixed(4)),
                    ramp30,
                    ramp60,
                    ramp120,
                    riseMaxDevPct: Number(riseMaxDevPct.toFixed(2)),
                    foamMaxDevPct: Number(foamMaxDevPct.toFixed(2)),
                };
            }""")

            a04_ok = (
                a04_res["calmMaxImpact"] < 1e-4
                and a04_res["calmMaxFoam"] < 1e-4
                and a04_res["calmSplashBorn"] == 0
                and a04_res["fwdPulse"]["seaSideSum"] > a04_res["fwdPulse"]["shoreSideSum"] * 2.0
                and a04_res["revPulse"]["shoreSideSum"] > a04_res["revPulse"]["seaSideSum"] * 2.0
                and abs(a04_res["decayRatio"] - math.exp(-1)) <= 0.03
                and a04_res["riseMaxDevPct"] <= 5.0
                and a04_res["foamMaxDevPct"] <= 10.0
            )
            results["checks"]["A04_contact_direction_decay_and_high_hz_invariance"] = {
                "passed": a04_ok,
                **a04_res,
            }

            # ------------------------------------------------------------------
            # Check 3 (A06 + M2 Sync): Unified GPU Impact -> RockSplash Sync across
            # High (FFT), Medium, Low + Live Async PBO latency (0-2 steps)
            # ------------------------------------------------------------------
            sync_res = page.evaluate("""async () => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                const ci = exp.coastalInteraction;

                async function testTierSync(tier, asyncMode) {
                    sw.setQuality(tier);
                    exp.weather.setWeather('storm', { duration: 0 });
                    exp.weather.setOverride('lightningEnabled', false);
                    exp.weather.setOverride('enableMacroWave', true);
                    exp.weather.setOverride('pauseFoamInjection', false);
                    ci.setSyntheticPulse({ enabled: false });
                    exp.rockSplash.setSyntheticPulse(null);
                    ci.setSyncSegmentReadback(!asyncMode);
                    exp.time.elapsed = 0;
                    exp.clearAllCoastalHistory();
                    if (asyncMode) {
                        // Drain previous test tier's SwiftShader queue so we measure true async PBO latency
                        exp.renderer.instance.getContext().finish();
                        await new Promise((r) => requestAnimationFrame(r));
                    }

                    const steps = asyncMode ? 14 : 18;
                    for (let i = 0; i < steps; i++) {
                        // In live async mode, render the canvas so Chromium compositor paces rAF realistically (1-2 step latency!)
                        exp.stepManualFrame(1 / 60, asyncMode);
                        if (asyncMode) {
                            await new Promise((r) => requestAnimationFrame(r));
                        }
                    }
                    const telNatural = exp.rockSplash.telemetry;
                    let usedPulseFallback = false;
                    if (telNatural.totalBorn === 0) {
                        usedPulseFallback = true;
                        ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 1.0, speed: 2.0, eta: 0.04, rise: 0.55 });
                        for (let i = 0; i < 6; i++) {
                            exp.stepManualFrame(1 / 60, asyncMode);
                            if (asyncMode) await new Promise((r) => requestAnimationFrame(r));
                        }
                        ci.setSyntheticPulse({ enabled: false });
                    }
                    const tel = exp.rockSplash.telemetry;
                    const log = exp.rockSplash.getSegmentEventLog();
                    const bornRecords = log.filter(r => r.splashBorn > 0);
                    const allBornValid = bornRecords.every(r => r.validWater && r.impact >= 0.28 && r.rise > 0.04);
                    const sampleRecord = bornRecords[0] || log[log.length - 1] || null;
                    ci.setSyncSegmentReadback(true);
                    return {
                        tier,
                        asyncMode,
                        fftEnabled: exp.ocean.spectrum.fftEnabled,
                        totalBorn: tel.totalBorn,
                        bornRecordCount: bornRecords.length,
                        allBornValid,
                        p95LatencySteps: tel.p95LatencySteps,
                        maxLatencySteps: tel.maxLatencySteps,
                        droppedEvents: tel.droppedEvents,
                        asyncReadbackActive: tel.asyncReadbackActive,
                        usedPulseFallback,
                        sampleRecord,
                    };
                }

                const lowSync = await testTierSync('low', false);
                const lowAsync = await testTierSync('low', true);
                const medSync = await testTierSync('medium', false);
                const highSync = await testTierSync('high', false);
                return { lowSync, medSync, highSync, lowAsync };
            }""")

            sync_ok = (
                a04_res["rainOnlySplashBorn"] == 0
                and a04_res["overtopSplashBorn"] == 0
                and a04_res["fwdPulse"]["splashBorn"] > 0
                and sync_res["lowSync"]["totalBorn"] > 0
                and sync_res["lowSync"]["allBornValid"]
                and sync_res["medSync"]["totalBorn"] > 0
                and sync_res["medSync"]["allBornValid"]
                and sync_res["highSync"]["totalBorn"] > 0
                and sync_res["highSync"]["allBornValid"]
                and sync_res["highSync"]["fftEnabled"] is True
                and sync_res["lowAsync"]["asyncReadbackActive"] is True
                and sync_res["lowAsync"]["totalBorn"] > 0
                and sync_res["lowAsync"]["allBornValid"]
                and sync_res["lowAsync"]["p95LatencySteps"] <= 2
            )
            results["checks"]["A06_unified_gpu_impact_splash_sync"] = {
                "passed": sync_ok,
                "rainOnlySplashBorn": a04_res["rainOnlySplashBorn"],
                "overtopSplashBorn": a04_res["overtopSplashBorn"],
                "strongPulseSplashBorn": a04_res["fwdPulse"]["splashBorn"],
                **sync_res,
            }

            # ------------------------------------------------------------------
            # Check 4 (M2 Freeze-Frame): dt=0 invariance across 10 view switches
            # ------------------------------------------------------------------
            freeze_res = page.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                sw.setQuality('low');
                exp.weather.setWeather('windy', { duration: 0 });
                exp.time.elapsed = 0;
                exp.clearAllCoastalHistory();
                for (let i = 0; i < 12; i++) exp.stepManualFrame(1 / 60, false);
                exp.stepManualFrame(1 / 60, true);

                const beforeTel = window.__SEAWAVE_CAPTURE__.getTelemetry();
                const beforeSum = window.__SEAWAVE_CAPTURE__.getCoastalChecksums();

                const views = [39, 40, 42, 43, 41, 0, 39, 42, 40, 43];
                const mismatches = [];
                for (const v of views) {
                    sw.setDebugView(v);
                    exp.stepManualFrame(0, true);
                    const curSum = window.__SEAWAVE_CAPTURE__.getCoastalChecksums();
                    const curTel = window.__SEAWAVE_CAPTURE__.getTelemetry();
                    if (
                        JSON.stringify(curSum) !== JSON.stringify(beforeSum) ||
                        curTel.simulationStepId !== beforeTel.simulationStepId ||
                        curTel.splash.totalBorn !== beforeTel.splash.totalBorn ||
                        curTel.splash.aliveCount !== beforeTel.splash.aliveCount
                    ) {
                        mismatches.push({ view: v, curSum, simStep: curTel.simulationStepId });
                    }
                }
                sw.setDebugView(0);
                const afterTel = window.__SEAWAVE_CAPTURE__.getTelemetry();
                return {
                    switches: views.length,
                    beforeSimStep: beforeTel.simulationStepId,
                    afterSimStep: afterTel.simulationStepId,
                    beforeRenderFrame: beforeTel.renderFrameId,
                    afterRenderFrame: afterTel.renderFrameId,
                    checksumsBefore: beforeSum,
                    mismatches,
                };
            }""")
            results["checks"]["M2_freeze_frame_dt0_invariance"] = {
                "passed": (
                    len(freeze_res["mismatches"]) == 0
                    and freeze_res["beforeSimStep"] == freeze_res["afterSimStep"]
                    and freeze_res["afterRenderFrame"] == freeze_res["beforeRenderFrame"] + 10
                ),
                **freeze_res,
            }

            # ------------------------------------------------------------------
            # Check 5 (M2 Benchmark Restore): Camera C2 & overrides restored on cancel AND complete
            # ------------------------------------------------------------------
            bench_restore_res = page.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                sw.setQuality('low');
                exp.weather.setWeather('windy', { duration: 0 });
                exp.weather.setOverride('coastFoamLifetime', 4.8);
                exp.camera.setFixedPreset('C2');
                exp.stepManualFrame(1 / 60, false);

                const beforeCam = exp.camera.getMatrixMetadata();
                const beforeWeather = sw.weather;
                const beforeLifetime = sw.state.coastFoamLifetime;

                // 1) Start & CANCEL benchmark
                exp.benchmark.start({ weathers: ['sunny'], settleFrames: 1, warmupSeconds: 0, sampleSeconds: 0.08, drainSeconds: 0.05 }, 1000);
                exp.benchmark.onFrame(1016, 16, 2, []);
                exp.benchmark.cancel();
                exp.stepManualFrame(0, false);
                const afterCancelCam = exp.camera.getMatrixMetadata();
                const afterCancelWeather = sw.weather;
                const afterCancelLifetime = sw.state.coastFoamLifetime;

                // 2) Start & COMPLETE benchmark
                exp.benchmark.start({ weathers: ['sunny'], settleFrames: 1, warmupSeconds: 0, sampleSeconds: 0.08, drainSeconds: 0.05 }, 2000);
                let t = 2000;
                for (let i = 0; i < 12 && exp.benchmark.isRunning; i++) {
                    t += 25;
                    exp.benchmark.onFrame(t, 16, 2, []);
                }
                exp.stepManualFrame(0, false);
                const afterDoneCam = exp.camera.getMatrixMetadata();
                const afterDoneWeather = sw.weather;
                const afterDoneLifetime = sw.state.coastFoamLifetime;

                // Restore defaults
                exp.weather.setOverride('coastFoamLifetime', 3.4);

                const posEq = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.01;
                return {
                    beforePreset: beforeCam.preset,
                    afterCancelPreset: afterCancelCam.preset,
                    afterDonePreset: afterDoneCam.preset,
                    cancelPosMatch: posEq(beforeCam.position, afterCancelCam.position),
                    donePosMatch: posEq(beforeCam.position, afterDoneCam.position),
                    cancelWeatherMatch: afterCancelWeather === beforeWeather && Math.abs(afterCancelLifetime - beforeLifetime) < 0.01,
                    doneWeatherMatch: afterDoneWeather === beforeWeather && Math.abs(afterDoneLifetime - beforeLifetime) < 0.01,
                    completedCleanly: !exp.benchmark.isRunning,
                };
            }""")
            results["checks"]["M2_benchmark_camera_and_override_restore"] = {
                "passed": (
                    bench_restore_res["afterCancelPreset"] == "C2"
                    and bench_restore_res["afterDonePreset"] == "C2"
                    and bench_restore_res["cancelPosMatch"]
                    and bench_restore_res["donePosMatch"]
                    and bench_restore_res["cancelWeatherMatch"]
                    and bench_restore_res["doneWeatherMatch"]
                    and bench_restore_res["completedCleanly"]
                ),
                **bench_restore_res,
            }

            print("[browser] Check 1-5 done, starting Check 6 (A07 201+21 Storm folding)...", file=sys.stderr, flush=True)
            # ------------------------------------------------------------------
            # Check 6 (A07): Actual GPU Triangle Signed Area Ratio Jtri in Storm
            # >= 201 timestamps (dt = 0.1s over 20s) + fine 0.02s scan around worst timestamp!
            # ------------------------------------------------------------------
            a07_res = page.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                sw.setQuality('high');
                exp.weather.setWeather('storm', { duration: 0 });
                exp.weather.setOverride('lightningEnabled', false);
                exp.camera.setFixedPreset('C0');

                let maxFolded = 0;
                let maxNearZero = 0;
                let globalMinJtri = Infinity;
                let globalMinP01 = Infinity;
                let worstTime = 10.0;
                let worstLoc = null;
                let totalTris = 0;
                let restDegenerate = 0;
                let validTris = 0;

                function auditAt(t) {
                    exp.time.elapsed = t;
                    exp.ocean.prepareWaveFrame(
                        exp.renderer.instance,
                        exp.weather.state,
                        exp.camera.instance.position,
                        t,
                        undefined,
                        true
                    );
                    const audit = exp.ocean.measureActualTriangleFolding(
                        exp.renderer.instance,
                        exp.weather.state,
                        exp.camera.instance.position,
                        t
                    );
                    totalTris = audit.totalTriangles;
                    restDegenerate = audit.restDegenerateTriangles;
                    validTris = audit.validTriangles;
                    if (audit.foldedCount > maxFolded) maxFolded = audit.foldedCount;
                    if (audit.nearZeroCount > maxNearZero) maxNearZero = audit.nearZeroCount;
                    if (audit.minJtri < globalMinJtri) {
                        globalMinJtri = audit.minJtri;
                        worstTime = Number(t.toFixed(3));
                        worstLoc = audit.worstLocation;
                    }
                    if (audit.p01Jtri < globalMinP01) globalMinP01 = audit.p01Jtri;
                }

                // 201 timestamps across 20s (dt = 0.1s)
                for (let k = 0; k <= 200; k++) {
                    auditAt(10.0 + k * 0.1);
                }
                const coarseWorst = worstTime;
                // Fine scan around worst timestamp (+-0.20s at 0.02s = 21 samples)
                for (let j = -10; j <= 10; j++) {
                    auditAt(coarseWorst + j * 0.02);
                }

                return {
                    coarseSamplesChecked: 201,
                    fineSamplesChecked: 21,
                    totalSamplesChecked: 222,
                    timeWindowSec: [10.0, 30.0],
                    coarseStepSec: 0.1,
                    fineStepSec: 0.02,
                    totalTriangles: totalTris,
                    restDegenerateTriangles: restDegenerate,
                    validTriangles: validTris,
                    maxFoldedCount: maxFolded,
                    maxNearZeroCount: maxNearZero,
                    minJtri: Number(globalMinJtri.toFixed(4)),
                    minP01Jtri: Number(globalMinP01.toFixed(4)),
                    worstTimeSec: worstTime,
                    worstLocation: worstLoc,
                };
            }""")
            results["checks"]["A07_storm_actual_triangle_folding"] = {
                "passed": a07_res["maxFoldedCount"] == 0 and a07_res["coarseSamplesChecked"] >= 201,
                **a07_res,
            }
            print(f"[browser] Check 6 (A07) done: minJtri={a07_res['minJtri']} folded={a07_res['maxFoldedCount']}, starting Check 7 (A09)...", file=sys.stderr, flush=True)

            # ------------------------------------------------------------------
            # Check 7 (A09): Quality Switching (10 switches) & Weather Transitions
            # ------------------------------------------------------------------
            a09_res = page.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                const ren = exp.renderer.instance;

                sw.setQuality('low');
                exp.stepManualFrame(1 / 60, true);
                const memStart = { ...ren.info.memory };

                const cloudSizes = [];
                const seq = ['high', 'medium', 'low', 'medium', 'high', 'low', 'medium', 'high', 'medium', 'low'];
                for (const q of seq) {
                    sw.setQuality(q);
                    exp.stepManualFrame(1 / 60, true);
                    // renders a full hemisphere, independent of viewport aspect.
                    const [scale,cap] = {high:[1.8,2816],medium:[1.44,1536],low:[1.152,832]}[q];
                    const span = Math.max(ren.domElement.width,ren.domElement.height);
                    const w = Math.max(512,Math.min(cap,32*Math.round(span*scale/32)));
                    const h = Math.round(w/5);
                    const map = exp.clouds.texture;
                    cloudSizes.push(exp.clouds.pixelCount === w*h &&
                        map.image.width === w && map.image.height === h && map.generateMipmaps);
                }
                const memEnd = { ...ren.info.memory };

                sw.setWeather('sunny', { duration: 0 });
                sw.setWeather('storm', { duration: 12 });
                for (let i = 0; i < 6; i++) exp.stepManualFrame(1.0, false);
                sw.setWeather('sunset', { duration: 12 });
                for (let i = 0; i < 12; i++) exp.stepManualFrame(1.0, false);
                const endSunElev = Number(sw.state.sunElevation.toFixed(2));

                return {
                    switches: seq.length,
                    cloudSizesMatched: cloudSizes.length === seq.length && cloudSizes.every(Boolean),
                    memStart,
                    memEnd,
                    geomDelta: memEnd.geometries - memStart.geometries,
                    texDelta: memEnd.textures - memStart.textures,
                    endSunElev,
                };
            }""")
            results["checks"]["A09_quality_switch_and_weather_stability"] = {
                "passed": (
                    a09_res["cloudSizesMatched"] and abs(a09_res["geomDelta"]) <= 1 and abs(a09_res["texDelta"]) <= 2
                    and fft_switch["initialTier"] == "low" and not fft_switch["initialFft"]
                    and fft_switch["tier"] == "high" and fft_switch["fftEnabled"]
                    and all(size == [128, 128] for size in fft_switch["sizes"].values())
                ),
                "lowToHighFft": fft_switch,
                **a09_res,
            }

            # ------------------------------------------------------------------
            # Check 8 (A10 + M3 RGBA8 Decay): ?forceNoFloatRT=1 + 30/60/120 Hz &
            # initial densities 0.2, 0.5, 0.85 zero-plateau verification (Section 5.4)
            # ------------------------------------------------------------------
            print("[browser] Check 1-7 done, starting Check 8 (RGBA8 fallback & multi-Hz decay)...", file=sys.stderr, flush=True)
            try:
                page.evaluate("() => window.__SEAWAVE__?.destroy?.()")
            except Exception:
                pass
            page.close()

            fb_errors = []
            page_fb = browser.new_page(viewport={"width": 640, "height": 360}, device_scale_factor=1)
            page_fb.on("console", lambda m: fb_errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page_fb.on("pageerror", lambda e: fb_errors.append(f"[pageerror] {e}"))
            page_fb.goto(
                f"http://127.0.0.1:{PORT}/?quality=low&weather=windy&capture=1&camera=C2&forceNoFloatRT=1",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            page_fb.wait_for_function("() => Boolean(window.__SEAWAVE__ && window.__SEAWAVE_CAPTURE__)", timeout=60000)
            fb_info = page_fb.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                const ci = exp.coastalInteraction;
                const ren = exp.renderer.instance;

                window.__SEAWAVE_CAPTURE__.stepFrames(5, 1/30, true);
                const snap = sw.getPerformanceSnapshot();
                const c = document.querySelector('canvas');
                const tmp = document.createElement('canvas');
                tmp.width = 16; tmp.height = 16;
                const ctx = tmp.getContext('2d');
                ctx.drawImage(c, 0, 0, 16, 16);
                const d = ctx.getImageData(0, 0, 16, 16).data;
                let sum = 0;
                for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i+1] + d[i+2];
                const meanLuma = Number((sum / (16 * 16 * 3)).toFixed(2));

                // RGBA8 long-duration decay matrix: densities [0.2, 0.5, 0.85] x [30, 60, 120] Hz
                // At tau=1.2s and 120Hz, 0.2*(1-exp(-1/144)) = 0.00138 < 0.5/255 = 0.00196 ->
                // strictly sub-LSB regime where naive 8-bit quantization stalls at 100% plateau!
                const tau = 1.2;
                exp.weather.setOverride('coastFoamLifetime', tau);
                exp.weather.setOverride('pauseFoamInjection', true);
                ci.setDisableDiffusionForTest(true);
                ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 0, speed: 0, eta: 0.0, rise: 0 });

                function samplePatchMean(tex) {
                    const cx = Math.floor(((0.0 - (-12.0)) / 24.0) * tex.width);
                    const cz = Math.floor(((0.0 - (-7.0)) / 16.0) * tex.height);
                    let acc = 0;
                    let cnt = 0;
                    for (let dz = -2; dz <= 2; dz++) {
                        for (let dx = -2; dx <= 2; dx++) {
                            acc += tex.data[((cz + dz) * tex.width + (cx + dx)) * 4];
                            cnt++;
                        }
                    }
                    return acc / cnt;
                }

                const matrix = [];
                const expectedTau = Math.exp(-1);
                for (const initD of [0.2, 0.5, 0.85]) {
                    for (const hz of [30, 60, 120]) {
                        exp.clearAllCoastalHistory();
                        exp.stepManualFrame(1 / hz, false);
                        ci.injectSyntheticFoamSpot(ren, 0.0, 0.0, 1.8, initD);
                        const dStart = samplePatchMean(ci.readRenderTargetForTest(ren, 'rockFoam'));
                        const stepsTau = Math.round(tau * hz);
                        for (let s = 0; s < stepsTau; s++) {
                            exp.stepManualFrame(1 / hz, false);
                        }
                        const dTau = samplePatchMean(ci.readRenderTargetForTest(ren, 'rockFoam'));
                        const stepsMore = Math.round((tau * 0.5) * hz);
                        for (let s = 0; s < stepsMore; s++) {
                            exp.stepManualFrame(1 / hz, false);
                        }
                        const dMore = samplePatchMean(ci.readRenderTargetForTest(ren, 'rockFoam'));
                        const ratioTau = dStart > 0.01 ? dTau / dStart : 0;
                        matrix.push({
                            initD,
                            hz,
                            tau,
                            dStart: Number(dStart.toFixed(4)),
                            dTau: Number(dTau.toFixed(4)),
                            dMore: Number(dMore.toFixed(4)),
                            ratioTau: Number(ratioTau.toFixed(4)),
                            ok: Math.abs(ratioTau - expectedTau) <= 0.08 && dMore < dTau * 0.72,
                        });
                    }
                }

                return {
                    supportsFloatRT: exp.renderer.supportsFloatRT,
                    fallbackReason: snap.fallbackReason,
                    meanLuma,
                    allDecayPassed: matrix.every(m => m.ok),
                    decayMatrix: matrix,
                };
            }""")
            page_fb.close()
            print("[browser] Check 8 done.", file=sys.stderr, flush=True)
            results["checks"]["A10_rgba8_encoded_fallback_and_decay"] = {
                "passed": (
                    len(fb_errors) == 0
                    and fb_info["supportsFloatRT"] is False
                    and bool(fb_info["fallbackReason"])
                    and fb_info["meanLuma"] > 10
                    and fb_info["allDecayPassed"] is True
                ),
                "errors": fb_errors,
                **fb_info,
            }

            browser.close()
    finally:
        stop_server(srv)

    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
