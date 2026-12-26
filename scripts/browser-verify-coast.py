#!/usr/bin/env python3
"""
Seawave V4.2 Real WebGL2 Headless Browser Integration Verification Suite.
Invoked automatically by `npm run test:coast` (unless --unit-only is passed).
Tests real WebGL2 shaders, RTs, standalone offline file:// loading, and coastal physics
under Chrome + SwiftShader (functional verification; hardware GPU benchmarks require a real GPU).
"""
import json
import math
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1]).resolve()
PORT = 5178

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
    time.sleep(1.5)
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


def main():
    srv = start_preview(ROOT, PORT)
    results = {
        "mode": "real_webgl2_headless_chrome",
        "renderer": "unknown",
        "checks": {},
    }

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                executable_path="/usr/bin/google-chrome",
                headless=True,
                args=CHROME_ARGS,
            )

            # ------------------------------------------------------------------
            # Check 1 (A01): Normal HTTP build + Standalone offline file:// build
            # ------------------------------------------------------------------
            page = browser.new_page(viewport={"width": 960, "height": 540}, device_scale_factor=1)
            http_errors = []
            page.on("console", lambda m: http_errors.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: http_errors.append(f"[pageerror] {e}"))

            page.goto(f"http://127.0.0.1:{PORT}/?quality=medium&weather=sunny&capture=1&camera=C0&seed=4201", wait_until="domcontentloaded")
            page.wait_for_function("() => Boolean(window.__SEAWAVE__ && window.__SEAWAVE_CAPTURE__)", timeout=45000)
            snap_http_and_luma = page.evaluate("""() => {
                window.__SEAWAVE_CAPTURE__.stepFrames(3, 1/60, true);
                const snap = window.__SEAWAVE__.getPerformanceSnapshot();
                const c = document.querySelector('canvas');
                const tmp = document.createElement('canvas');
                tmp.width = 16; tmp.height = 16;
                const ctx = tmp.getContext('2d');
                ctx.drawImage(c, 0, 0, 16, 16);
                const d = ctx.getImageData(0, 0, 16, 16).data;
                let sum = 0;
                for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i+1] + d[i+2];
                return { snap, meanLuma: sum / (16 * 16 * 3) };
            }""")
            results["renderer"] = snap_http_and_luma["snap"]["webglRenderer"]
            non_black_http = snap_http_and_luma["meanLuma"]

            # Standalone offline file:// test (abort all external http/https requests!)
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
            non_black_off = page_off.evaluate("""() => {
                window.__SEAWAVE_CAPTURE__.stepFrames(2, 1/60, true);
                const c = document.querySelector('canvas');
                const tmp = document.createElement('canvas');
                tmp.width = 16; tmp.height = 16;
                const ctx = tmp.getContext('2d');
                ctx.drawImage(c, 0, 0, 16, 16);
                const d = ctx.getImageData(0, 0, 16, 16).data;
                let sum = 0;
                for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i+1] + d[i+2];
                return sum / (16 * 16 * 3);
            }""")
            page_off.close()

            results["checks"]["A01_http_and_offline_standalone"] = {
                "passed": (
                    len(http_errors) == 0
                    and len(offline_errors) == 0
                    and len(blocked_ext) == 0
                    and non_black_http > 10
                    and non_black_off > 10
                ),
                "httpErrors": http_errors,
                "offlineErrors": offline_errors,
                "externalRequestsBlocked": blocked_ext,
                "httpMeanLuma": round(non_black_http, 2),
                "offlineMeanLuma": round(non_black_off, 2),
            }

            # ------------------------------------------------------------------
            # Check 2 (A04 + A06): Calm Still Water, Directional Pulse Reversal,
            # Exponential Decay (e^-1), 30/60Hz Timestep Invariance, Rain-Only Zero Splash
            # ------------------------------------------------------------------
            a04_res = page.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                const ci = exp.coastalInteraction;
                const ren = exp.renderer.instance;

                // 1) Calm still water (zero waves, zero wind) for 10s (60 steps of 1/6s) -> ZERO impact, foam, splash!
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

                // 2) Rain-only zero-flow test (A06): rainIntensity=1.0, still water -> 0 rock splash births!
                exp.weather.setOverride('rainIntensity', 1.0);
                exp.rockSplash.reset(4201);
                for (let i = 0; i < 30; i++) {
                    exp.stepManualFrame(1 / 30, false);
                }
                const rainOnlySplashBorn = exp.rockSplash.telemetry.totalBorn;
                exp.weather.setOverride('rainIntensity', 0.0);

                // 3) Directional pulse +Z then reversed -Z around Right Main Rock (7.4, -0.4):
                //    With +Z flow, seaward (-Z) face (z < -0.4) gets impact hotspot;
                //    With -Z flow, shoreward (+Z) face (z > -0.4) gets impact hotspot!
                function measureNorthSouthImpact(dirZ) {
                    exp.clearAllCoastalHistory();
                    ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ, speed: 1.8, eta: 0.02, rise: 0.45 });
                    exp.rockSplash.setSyntheticPulse({ enabled: true, dirX: 0, dirZ, speed: 1.8, eta: 0.02, rise: 0.45 });
                    exp.stepManualFrame(1 / 60, false); // cold start
                    exp.stepManualFrame(1 / 60, false); // active pulse
                    const flow = ci.readRenderTargetForTest(ren, 'flowImpact');
                    let seaSideSum = 0; // z < -0.4 around right_main
                    let shoreSideSum = 0; // z > -0.4 around right_main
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

                // 4) Pure exponential decay verification: spot=0.8 at open water (0, 0), zero flow, no diffusion,
                //    pauseFoamInjection=true, tau=3.4s -> after t=3.4s remaining ratio must be exp(-1)=0.3679 +- 0.03!
                const tau = 3.4;
                exp.weather.setOverride('coastFoamLifetime', tau);
                exp.weather.setOverride('pauseFoamInjection', true);
                ci.setDisableDiffusionForTest(true);
                ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 0, speed: 0, eta: 0.0, rise: 0 });
                exp.rockSplash.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 0, speed: 0, eta: 0.0, rise: 0 });
                exp.clearAllCoastalHistory();
                exp.stepManualFrame(1 / 60, false); // init surface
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

                // 5) 30 Hz vs 60 Hz timestep invariance on identical 0.5s pulse -> integrated density diff <= 10%!
                ci.setDisableDiffusionForTest(false);
                exp.weather.setOverride('pauseFoamInjection', false);
                function integratePulseDensity(hz) {
                    exp.clearAllCoastalHistory();
                    ci.setSyntheticPulse({ enabled: true, dirX: 0, dirZ: 1.0, speed: 1.6, eta: 0.0, rise: 0.35 });
                    const dt = 1 / hz;
                    const steps = Math.round(0.5 * hz);
                    for (let i = 0; i < steps + 1; i++) {
                        exp.stepManualFrame(dt, false);
                    }
                    const foam = ci.readRenderTargetForTest(ren, 'rockFoam');
                    let sum = 0;
                    for (let i = 0; i < foam.data.length; i += 4) sum += foam.data[i];
                    return sum;
                }
                const int30 = integratePulseDensity(30);
                const int60 = integratePulseDensity(60);
                const hzRelDiff = int60 > 0 ? Math.abs(int30 - int60) / int60 : 1.0;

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
                    fwdPulse,
                    revPulse,
                    decayStart: Number(d0.toFixed(4)),
                    decayAfterTau: Number(d1.toFixed(4)),
                    decayRatio: Number(decayRatio.toFixed(4)),
                    expectedDecayRatio: Number(Math.exp(-1).toFixed(4)),
                    int30: Number(int30.toFixed(2)),
                    int60: Number(int60.toFixed(2)),
                    hzRelDiffPct: Number((hzRelDiff * 100).toFixed(2)),
                };
            }""")

            a04_ok = (
                a04_res["calmMaxImpact"] < 1e-4
                and a04_res["calmMaxFoam"] < 1e-4
                and a04_res["calmSplashBorn"] == 0
                and a04_res["fwdPulse"]["seaSideSum"] > a04_res["fwdPulse"]["shoreSideSum"] * 2.0
                and a04_res["revPulse"]["shoreSideSum"] > a04_res["revPulse"]["seaSideSum"] * 2.0
                and abs(a04_res["decayRatio"] - math.exp(-1)) <= 0.03
                and a04_res["hzRelDiffPct"] <= 10.0
            )
            results["checks"]["A04_contact_direction_decay_and_dt_invariance"] = {
                "passed": a04_ok,
                **a04_res,
            }
            results["checks"]["A06_rain_only_zero_splash_and_impact_triggers"] = {
                "passed": a04_res["rainOnlySplashBorn"] == 0 and a04_res["fwdPulse"]["splashBorn"] > 0,
                "rainOnlySplashBorn": a04_res["rainOnlySplashBorn"],
                "strongPulseSplashBorn": a04_res["fwdPulse"]["splashBorn"],
            }

            # ------------------------------------------------------------------
            # Check 3 (A07): Actual GPU Triangle Signed Area Ratio Jtri in Storm (20s @ 0.5s intervals + dense peak)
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
                let worstTime = 0;
                let worstLoc = null;
                let totalTris = 0;
                let restDegenerate = 0;
                let validTris = 0;

                // Sample 20s of Storm at 0.2s increments (100 real GPU mesh audits!)
                // Note: spectrum.update + measureActualTriangleFolding is super fast (~3ms/step in SwiftShader!)
                for (let k = 0; k <= 100; k++) {
                    const t = 10.0 + k * 0.2;
                    exp.time.elapsed = t;
                    exp.ocean.prepareWaveFrame(
                        exp.renderer.instance,
                        exp.weather.state,
                        exp.camera.instance.position,
                        t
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
                        worstTime = Number(t.toFixed(2));
                        worstLoc = audit.worstLocation;
                    }
                    if (audit.p01Jtri < globalMinP01) globalMinP01 = audit.p01Jtri;
                }
                return {
                    samplesChecked: 101,
                    timeWindowSec: [10.0, 30.0],
                    stepSec: 0.2,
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
                "passed": a07_res["maxFoldedCount"] == 0,
                **a07_res,
            }

            # ------------------------------------------------------------------
            # Check 4 (A09): Quality Switching (10 switches) & Weather Transitions Resource Stability
            # ------------------------------------------------------------------
            a09_res = page.evaluate("""() => {
                const sw = window.__SEAWAVE__;
                const exp = sw.experience;
                const ren = exp.renderer.instance;

                // Baseline memory at low
                sw.setQuality('low');
                exp.stepManualFrame(1 / 60, true);
                const memStart = { ...ren.info.memory };

                const seq = ['high', 'medium', 'low', 'medium', 'high', 'low', 'medium', 'high', 'medium', 'low'];
                for (const q of seq) {
                    sw.setQuality(q);
                    exp.stepManualFrame(1 / 60, true);
                }
                const memEnd = { ...ren.info.memory };

                // Weather transition Sunny -> Storm -> Sunset + mid-transition retarget
                sw.setWeather('sunny', { duration: 0 });
                sw.setWeather('storm', { duration: 12 });
                for (let i = 0; i < 6; i++) exp.stepManualFrame(1.0, false);
                sw.setWeather('sunset', { duration: 12 });
                for (let i = 0; i < 12; i++) exp.stepManualFrame(1.0, false);
                const endSunElev = Number(sw.state.sunElevation.toFixed(2));

                return {
                    switches: seq.length,
                    memStart,
                    memEnd,
                    geomDelta: memEnd.geometries - memStart.geometries,
                    texDelta: memEnd.textures - memStart.textures,
                    endSunElev,
                };
            }""")
            results["checks"]["A09_quality_switch_and_weather_stability"] = {
                "passed": abs(a09_res["geomDelta"]) <= 1 and abs(a09_res["texDelta"]) <= 2,
                **a09_res,
            }

            # ------------------------------------------------------------------
            # Check 5 (A10): RGBA8 Encoded Fallback (?forceNoFloatRT=1)
            # ------------------------------------------------------------------
            try:
                page.evaluate("() => window.__SEAWAVE__?.dispose?.()")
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
                window.__SEAWAVE_CAPTURE__.stepFrames(5, 1/30, true);
                const snap = window.__SEAWAVE__.getPerformanceSnapshot();
                const c = document.querySelector('canvas');
                const tmp = document.createElement('canvas');
                tmp.width = 16; tmp.height = 16;
                const ctx = tmp.getContext('2d');
                ctx.drawImage(c, 0, 0, 16, 16);
                const d = ctx.getImageData(0, 0, 16, 16).data;
                let sum = 0;
                for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i+1] + d[i+2];
                return {
                    supportsFloatRT: window.__SEAWAVE__.experience.renderer.supportsFloatRT,
                    fallbackReason: snap.fallbackReason,
                    meanLuma: Number((sum / (16 * 16 * 3)).toFixed(2)),
                };
            }""")
            page_fb.close()
            results["checks"]["A10_rgba8_encoded_fallback"] = {
                "passed": (
                    len(fb_errors) == 0
                    and fb_info["supportsFloatRT"] is False
                    and bool(fb_info["fallbackReason"])
                    and fb_info["meanLuma"] > 10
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
