#!/usr/bin/env node
/**
 * Seawave Automated Coastal & Core Verification Suite (`npm run test:coast`)
 * Covers Section 04, 05, 06, 08, 11, 13 (A01-A10):
 * - Analytic global foam weights (18 checkpoints + rock perimeter scan)
 * - Rock watertight 2-manifold & seabed anchoring audit (High/Medium/Low)
 * - 3D horizontal cross-section SDF accuracy & overtop clearance audit
 * - PerformanceMonitor & BenchmarkRunner async GPU query queue unit tests, including drain
 * - Standalone HTML offline/escaping audit
 * - Optional/auto real WebGL2 headless browser integration checks (A01, A04, A06, A07, A09, A10)
 *
 * Exits non-zero on any failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const {version}=JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8'));
const args = new Set(process.argv.slice(2));
const skipBrowser = args.has('--unit-only');
const outJsonArgIdx = process.argv.indexOf('--out');
const outJsonPath =
  outJsonArgIdx >= 0 && process.argv[outJsonArgIdx + 1]
    ? path.resolve(process.argv[outJsonArgIdx + 1])
    : null;

const report = {
  version: `V${version}`,
  timestampIso: new Date().toISOString(),
  nodeVersion: process.version,
  unitTests: {},
  browserTests: null,
  passed: true,
  failures: [],
};

function record(section, name, passed, details) {
  section[name] = { passed, ...details };
  const tag = passed ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name}`);
  if (!passed) {
    report.passed = false;
    report.failures.push({ name, details });
    console.error('  Details:', JSON.stringify(details));
  }
}

// Compile needed TS modules into a temp directory using local esbuild (via Vite's dep)
async function bundleTsModule(entryRelPath, outFile) {
  const esbuildPath = path.join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js');
  const esbuild = await import(pathToFileURL(esbuildPath).href);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['three'],
    logLevel: 'silent',
  });
  return import(pathToFileURL(outFile).href);
}

const cacheBase = path.join(ROOT, 'node_modules', '.cache');
fs.mkdirSync(cacheBase, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(cacheBase, 'seawave-v42-test-'));

try {
  // Load real TypeScript modules
  const coastLayout = await bundleTsModule(
    'src/ocean/CoastLayout.ts',
    path.join(tmpDir, 'CoastLayout.mjs')
  );
  const rockGeo = await bundleTsModule(
    'src/ocean/RockGeometry.ts',
    path.join(tmpDir, 'RockGeometry.mjs')
  );
  const rockSdfMod = await bundleTsModule(
    'src/ocean/RockDistanceField.ts',
    path.join(tmpDir, 'RockDistanceField.mjs')
  );
  const perfMod = await bundleTsModule(
    'src/core/PerformanceMonitor.ts',
    path.join(tmpDir, 'PerformanceMonitor.mjs')
  );
  const benchMod = await bundleTsModule(
    'src/core/BenchmarkRunner.ts',
    path.join(tmpDir, 'BenchmarkRunner.mjs')
  );

  // =========================================================================
  // 1. A02 — Global Foam Weight Checkpoints (Section 04.1)
  // =========================================================================
  const { QualityManager } = await bundleTsModule(
    'src/core/QualityManager.ts', path.join(tmpDir, 'QualityManager.mjs')
  );
  const quality = new QualityManager('auto');
  const autoTier = quality.currentTier;
  const changes = [];
  quality.onChange((p, tierChanged) => changes.push({ tier: p.tier, tierChanged }));
  for (let i = 0; i < 20; ++i) quality.update(0.05, 20);
  const reduced = quality.dynamicScale;
  quality.setSetting(autoTier);
  for (let i = 0; i < 150; ++i) quality.update(0.05, 20);
  record(report.unitTests, 'A09_auto_to_fixed_resolution',
    reduced < 1 && quality.dynamicScale === 1 && quality.currentTier === autoTier &&
    changes.length === 1 && !changes[0].tierChanged,
    { autoTier, reduced, fixed: quality.dynamicScale, changes });

  const checkpointSamples = [
    { x: -6.8, z: 1.8, expectedWeight: 1.0, expectedDensity: 0.8 },
    { x: -4.9, z: 3.4, expectedWeight: 1.0, expectedDensity: 0.8 },
    { x: 7.4, z: -0.4, expectedWeight: 1.0, expectedDensity: 0.8 },
    { x: 5.6, z: 3.1, expectedWeight: 1.0, expectedDensity: 0.8 },
    { x: 0, z: 11.5, expectedWeight: 0.5, expectedDensity: 0.4 },
    { x: 0, z: 14, expectedWeight: 0, expectedDensity: 0 },
    { x: 0, z: 9, expectedWeight: 1.0, expectedDensity: 0.8 },
    { x: 0, z: 16, expectedWeight: 0, expectedDensity: 0 },
    { x: 0, z: 20, expectedWeight: 0, expectedDensity: 0 },
    { x: 80, z: 0, expectedWeight: 0, expectedDensity: 0 },
    { x: -80, z: 0, expectedWeight: 0, expectedDensity: 0 },
    { x: 0, z: -144, expectedWeight: 0, expectedDensity: 0 },
    { x: 0, z: -154, expectedWeight: 0, expectedDensity: 0 },
    { x: 0, z: -125.2, expectedWeight: 0.5, expectedDensity: 0.4 },
    { x: 61.2, z: -40, expectedWeight: 0.5, expectedDensity: 0.4 },
    { x: -61.2, z: -40, expectedWeight: 0.5, expectedDensity: 0.4 },
    { x: 61.2, z: 11.5, expectedWeight: 0.25, expectedDensity: 0.2 },
    { x: 0, z: -40, expectedWeight: 1.0, expectedDensity: 0.8 },
  ];

  const weightMismatches = [];
  let maxAbsErr = 0;
  for (const s of checkpointSamples) {
    const w = coastLayout.computeGlobalFoamWeightCPU(s.x, s.z);
    const pureDensity = 0.8 * w; // Single weight application (not w^2!)
    const wErr = Math.abs(w - s.expectedWeight);
    const dErr = Math.abs(pureDensity - s.expectedDensity);
    maxAbsErr = Math.max(maxAbsErr, wErr, dErr);
    if (wErr > 0.001 || dErr > 0.001) {
      weightMismatches.push({ ...s, actualWeight: w, actualDensity: pureDensity });
    }
  }

  // Scan rock waterline perimeters: every point around all 4 rocks must have w >= 0.99
  let minRockPerimeterW = 1.0;
  for (const r of coastLayout.COASTAL_ROCKS) {
    for (let k = 0; k < 24; k++) {
      const ang = (k / 24) * Math.PI * 2;
      const px = r.x + Math.cos(ang) * (r.radius * 1.15);
      const pz = r.z + Math.sin(ang) * (r.radius * 1.15);
      const w = coastLayout.computeGlobalFoamWeightCPU(px, pz);
      if (w < minRockPerimeterW) minRockPerimeterW = w;
    }
  }

  record(
    report.unitTests,
    'A02_global_foam_weight_checkpoints',
    weightMismatches.length === 0 && minRockPerimeterW >= 0.99,
    {
      sampleCount: checkpointSamples.length,
      maxAbsErr: Number(maxAbsErr.toFixed(6)),
      minRockPerimeterWeight: Number(minRockPerimeterW.toFixed(6)),
      mismatches: weightMismatches,
    }
  );

  // =========================================================================
  // 2. A03 — Rock Watertight Manifold & Seabed Anchoring (Section 05)
  // =========================================================================
  const rockAuditsByTier = {};
  let allRocksPass = true;
  for (const tier of ['high', 'medium', 'low']) {
    const meshes = rockGeo.buildAllCoastalRockMeshes(tier);
    const audits = rockGeo.auditRockAnchoring(meshes, 0.15);
    const totalTris = audits.reduce((a, b) => a + b.triangleCount, 0);
    const tierOk =
      audits.every((a) => a.passed) &&
      (tier !== 'high' || (totalTris >= 12000 && totalTris <= 30000));
    if (!tierOk) allRocksPass = false;
    rockAuditsByTier[tier] = { totalTriangles: totalTris, rocks: audits, passed: tierOk };
    for (const m of meshes) m.geometry.dispose();
  }
  record(report.unitTests, 'A03_rock_anchoring_and_manifold', allRocksPass, rockAuditsByTier);

  // =========================================================================
  // 3. A03 — 3D Cross-Section Rock SDF Accuracy & Overtop Clearance (Section 06.2)
  // =========================================================================
  const sdfReports = {};
  let allSdfPass = true;
  for (const tier of ['high', 'medium', 'low']) {
    const meshes = rockGeo.buildAllCoastalRockMeshes(tier);
    const cfg = rockSdfMod.getSdfConfigForTier(tier);
    const t0 = performance.now();
    const sdf = new rockSdfMod.RockDistanceField(meshes, cfg);
    const bakeMs = Number((performance.now() - t0).toFixed(1));
    const acc = rockSdfMod.auditSdfAccuracy(meshes, sdf, tier === 'high' ? 1.5 : 2.0);

    // Verify interior is negative, far exterior is positive, and above crown is positive (no fake air wall!)
    let signOk = true;
    for (const m of meshes) {
      const dInside = sdf.sampleDistanceCPU(m.rock.x, -0.1, m.rock.z);
      const dAbove = sdf.sampleDistanceCPU(m.rock.x, m.bounds.maxY + 0.15, m.rock.z);
      if (!(dInside < -0.15 && dAbove > 0.1)) {
        signOk = false;
      }
    }
    const dOpenWater = sdf.sampleDistanceCPU(0.0, 0.0, 0.0);
    if (dOpenWater < 1.2) signOk = false;

    const tierPass = acc.passed && signOk;
    if (!tierPass) allSdfPass = false;
    sdfReports[tier] = {
      bakeMs,
      memoryMiB: Number((sdf.byteLength / (1024 * 1024)).toFixed(3)),
      contourCandidates: sdf.contourCandidates.length,
      signOk,
      ...acc,
    };
    sdf.dispose();
    for (const m of meshes) m.geometry.dispose();
  }
  record(report.unitTests, 'A03_rock_sdf_accuracy', allSdfPass, sdfReports);

  // =========================================================================
  // 4. A10 — PerformanceMonitor & BenchmarkRunner Async GPU Query Queue (Section 11.6)
  // =========================================================================
  function createMockTimerGL({ hasExt = true } = {}) {
    let nextQId = 1;
    const queries = new Map();
    let disjointFlag = false;
    const TIME_ELAPSED_EXT = 0x88bf;
    const GPU_DISJOINT_EXT = 0x8fbb;
    const QUERY_RESULT_AVAILABLE = 0x8867;
    const QUERY_RESULT = 0x8866;
    const RENDERER = 0x1f01;

    return {
      gl: {
        QUERY_RESULT_AVAILABLE,
        QUERY_RESULT,
        RENDERER,
        getExtension(name) {
          if (name === 'EXT_disjoint_timer_query_webgl2') {
            return hasExt ? { TIME_ELAPSED_EXT, GPU_DISJOINT_EXT } : null;
          }
          return null;
        },
        getParameter(pname) {
          if (pname === GPU_DISJOINT_EXT) {
            const val = disjointFlag;
            disjointFlag = false;
            return val;
          }
          if (pname === RENDERER) return 'MockWebGL2';
          return null;
        },
        createQuery() {
          const q = { id: nextQId++, ready: false, ns: 0 };
          queries.set(q.id, q);
          return q;
        },
        deleteQuery(q) {
          if (q) queries.delete(q.id);
        },
        beginQuery(_target, q) {
          q.ready = false;
          q.ns = 0;
        },
        endQuery(_target) {},
        getQueryParameter(q, pname) {
          if (pname === QUERY_RESULT_AVAILABLE) return q.ready;
          if (pname === QUERY_RESULT) return q.ns;
          return 0;
        },
      },
      setQueryReady(qId, ms) {
        const q = queries.get(qId);
        if (q) {
          q.ready = true;
          q.ns = Math.round(ms * 1e6);
        }
      },
      markAllReady(ms) {
        for (const q of queries.values()) {
          if (!q.ready) {
            q.ready = true;
            q.ns = Math.round(ms * 1e6);
          }
        }
      },
      triggerDisjoint() {
        disjointFlag = true;
      },
      getQueries: () => Array.from(queries.values()),
    };
  }

  // Scenario A: 3 frames no result, 2 frames return in 1 poll, cross-weather delayed completion, duplicate frameId
  const mockA = createMockTimerGL({ hasExt: true });
  const pmA = new perfMod.PerformanceMonitor(mockA.gl, { maxPendingFrames: 12, queryTimeoutMs: 5000 });

  let weatherPrepared = [];
  let restoredCalled = false;
  let completedReport = null;
  const benchA = new benchMod.BenchmarkRunner({
    getCurrentStateSnapshot: () => ({
      weather: 'sunny',
      qualitySetting: 'high',
      dynamicScale: 1,
      interactive: true,
      paused: false,
      lightningEnabled: true,
      debugView: 0,
    }),
    prepareWeatherForBenchmark: (w) => weatherPrepared.push(w),
    lockForBenchmark: () => {},
    restoreAfterBenchmark: () => {
      restoredCalled = true;
    },
    getEnvironmentMetadata: () => ({
      userAgent: 'node-test',
      webglRenderer: 'MockWebGL2',
      isSoftwareRenderer: false,
      internalResolution: '1920x1080',
      nativeDpr: 1,
      effectiveDpr: 1,
      qualityPreset: 'HIGH (fixed)',
      foamSimResolution: '1024x1024',
      coastGridLabel: '480x320x32',
      activeRenderTargets: 30,
      estimatedRtMemoryMB: 45,
      estimatedCoastMemoryMB: 14,
      fallbackReason: null,
      gpuTimingAvailable: true,
      gpuTimingStatus: 'Mock',
    }),
    getGpuQueryCounters: () => pmA.getQueryCounters(),
    getPendingGpuCountForRun: (runId) => pmA.getPendingCountForRun(runId),
  });
  benchA.setCallbacks({ onComplete: (r) => (completedReport = r) });
  benchA.start({ weathers: ['sunny', 'windy'], settleFrames: 1, warmupSeconds: 0, sampleSeconds: 0.1, drainSeconds: 0.5 }, 1000);

  // Frame 1: stabilizing -> transitions to sampling
  let nowT = 1016;
  benchA.onFrame(nowT, 16.0, 2.0, []);

  // Submit 3 frames of sunny sampling (none ready yet -> 3 consecutive frames with 0 GPU results)
  const sunnyQueryIds = [];
  for (let f = 1; f <= 3; f++) {
    nowT += 40;
    pmA.beginFrame(nowT, {
      runId: benchA.currentRunId,
      presetIndex: benchA.currentPresetIndex,
      weather: benchA.currentWeather,
      phase: benchA.currentPhase,
      frameId: f,
      submitTime: nowT,
    });
    // Nested pass test: otherPasses wraps oceanShading -> both segments must accumulate!
    pmA.beginGpuPass('otherPasses');
    pmA.beginGpuPass('oceanShading');
    pmA.endGpuPass('oceanShading');
    pmA.endGpuPass('otherPasses');
    pmA.endFrame(2.5);
    sunnyQueryIds.push(mockA.getQueries().map((q) => q.id));
    benchA.onFrame(nowT, 16.0, 2.5, pmA.consumeCompletedGpuFrames());
  }
  // At this point sunny finished sampling (3*40ms=120ms >= 0.1s) and switched to windy!
  // Now resolve sunny frames 1 & 2 simultaneously in ONE poll during windy!
  for (const q of mockA.getQueries()) {
    q.ready = true;
    q.ns = 2_000_000; // 2ms per query segment (3 segments per frame = 6ms total)
  }
  nowT += 16;
  pmA.pollCompletedGpuQueries(nowT);
  const batchCompleted = pmA.consumeCompletedGpuFrames();
  // Inject a deliberate duplicate of frameId=1 to verify deduplication!
  const withDup = [...batchCompleted, batchCompleted[0]];
  benchA.onFrame(nowT, 16.0, 2.0, withDup); // windy stabilizing

  // Leave the last sampled frame pending to exercise a real benchmark drain.
  function submitWindyFrame(f) {
    nowT += 40;
    pmA.beginFrame(nowT, {
      runId: benchA.currentRunId,
      presetIndex: benchA.currentPresetIndex,
      weather: benchA.currentWeather,
      phase: benchA.currentPhase,
      frameId: f,
      submitTime: nowT,
    });
    pmA.beginGpuPass('coastFlow');
    pmA.endGpuPass('coastFlow');
    pmA.endFrame(2.0);
    benchA.onFrame(nowT, 16.0, 2.0, pmA.consumeCompletedGpuFrames());
  }
  for (let f = 10; f <= 12; f++) {
    submitWindyFrame(f);
    if (f < 12) mockA.markAllReady(4.0);
  }
  const beforeDrain = pmA.getQueryCounters();
  const enteredDrain = benchA.isRunning && benchA.currentPhase === 'draining';
  submitWindyFrame(13); // No result yet. Rendering must not extend the queue.
  const waitingForLastSample = benchA.isRunning && pmA.pendingCount === 1;
  mockA.markAllReady(4.0);
  submitWindyFrame(14); // Poll the last result and finish before the 500 ms timeout.
  const afterDrain = pmA.getQueryCounters();
  const drainOk =
    enteredDrain && waitingForLastSample && !benchA.isRunning &&
    beforeDrain.pending === 1 && afterDrain.pending === 0 &&
    afterDrain.submitted === beforeDrain.submitted &&
    afterDrain.dropped === beforeDrain.dropped;

  const sunnyRes = completedReport?.results?.find((r) => r.weather === 'sunny');
  const windyRes = completedReport?.results?.find((r) => r.weather === 'windy');
  const queueScenarioAOk =
    Boolean(completedReport) &&
    completedReport.version === `V${version}` &&
    restoredCalled &&
    sunnyRes?.gpuQueryStats?.validGpu === 3 &&
    Math.abs((sunnyRes?.avgGpuFrameTimeMs ?? 0) - 6.0) < 0.01 &&
    Math.abs((sunnyRes?.avgGpuPassesMs?.otherPassesMs ?? 0) - 4.0) < 0.01 &&
    Math.abs((sunnyRes?.avgGpuPassesMs?.oceanShadingMs ?? 0) - 2.0) < 0.01 &&
    windyRes?.gpuQueryStats?.validGpu === 3;

  // Scenario B: Disjoint + Cancel/Restart isolation + Missing extension
  const mockB = createMockTimerGL({ hasExt: true });
  const pmB = new perfMod.PerformanceMonitor(mockB.gl);
  pmB.beginFrame(2000, { runId: 1, presetIndex: 0, weather: 'sunny', phase: 'sampling', frameId: 1, submitTime: 2000 });
  pmB.beginGpuPass('foamSim');
  pmB.endGpuPass('foamSim');
  pmB.endFrame(1.5);
  mockB.triggerDisjoint();
  pmB.pollCompletedGpuQueries(2016);
  const disjointOk =
    pmB.getQueryCounters().disjoint === 1 &&
    pmB.pendingCount === 0 &&
    pmB.lastGpuFrameTimeMs === null;

  // Missing extension fallback
  const mockNoExt = createMockTimerGL({ hasExt: false });
  const pmNoExt = new perfMod.PerformanceMonitor(mockNoExt.gl);
  const noExtOk =
    pmNoExt.gpuTimingSupported === false && pmNoExt.lastGpuFrameTimeMs === null;

  // Cancel & restart isolation
  let cancelCalled = false;
  const benchC = new benchMod.BenchmarkRunner({
    getCurrentStateSnapshot: () => ({
      weather: 'sunny',
      qualitySetting: 'high',
      dynamicScale: 1,
      interactive: true,
      paused: false,
      lightningEnabled: true,
      debugView: 0,
    }),
    prepareWeatherForBenchmark: () => {},
    lockForBenchmark: () => {},
    restoreAfterBenchmark: () => {},
    getEnvironmentMetadata: () => ({
      userAgent: 'node-test',
      webglRenderer: 'Mock',
      isSoftwareRenderer: false,
      internalResolution: '1920x1080',
      nativeDpr: 1,
      effectiveDpr: 1,
      qualityPreset: 'HIGH',
      foamSimResolution: '1024x1024',
      coastGridLabel: '480x320x32',
      activeRenderTargets: 30,
      estimatedRtMemoryMB: 45,
      estimatedCoastMemoryMB: 14,
      fallbackReason: null,
      gpuTimingAvailable: false,
      gpuTimingStatus: 'Unavailable',
    }),
  });
  benchC.setCallbacks({ onCancel: () => (cancelCalled = true) });
  benchC.start({ weathers: ['sunny'], settleFrames: 1, warmupSeconds: 0, sampleSeconds: 0.1 }, 3000);
  const oldRunId = benchC.currentRunId;
  benchC.cancel();
  benchC.start({ weathers: ['sunny'], settleFrames: 1, warmupSeconds: 0, sampleSeconds: 0.1 }, 3100);
  const newRunId = benchC.currentRunId;
  // Feed a stale query from oldRunId -> must be ignored!
  benchC.onFrame(3116, 16.0, 1.0, []);
  benchC.ingestCompletedGpuFrames([
    {
      meta: { runId: oldRunId, presetIndex: 0, weather: 'sunny', phase: 'sampling', frameId: 99, submitTime: 3005 },
      totalMs: 99.0,
      passes: perfMod.createNullPassTimings(),
    },
  ]);
  let repC = null;
  benchC.setCallbacks({ onComplete: (r) => (repC = r) });
  benchC.onFrame(3180, 16.0, 1.0, []);
  benchC.onFrame(3240, 16.0, 1.0, []);
  const cancelIsolationOk =
    cancelCalled &&
    newRunId > oldRunId &&
    repC !== null &&
    repC.results[0].avgGpuFrameTimeMs === null &&
    repC.results[0].gpuQueryStats.validGpu === 0;

  record(
    report.unitTests,
    'A10_async_gpu_query_queue_and_benchmark',
    queueScenarioAOk && drainOk && disjointOk && noExtOk && cancelIsolationOk,
    {
      queueScenarioAOk,
      drainOk,
      disjointOk,
      noExtOk,
      cancelIsolationOk,
      sunnyValidGpu: sunnyRes?.gpuQueryStats?.validGpu ?? null,
      sunnyOtherPassesMs: sunnyRes?.avgGpuPassesMs?.otherPassesMs ?? null,
      sunnyOceanShadingMs: sunnyRes?.avgGpuPassesMs?.oceanShadingMs ?? null,
      windyValidGpu: windyRes?.gpuQueryStats?.validGpu ?? null,
    }
  );

  // =========================================================================
  // 5. A01 — Standalone HTML Safety & Offline Audit
  // =========================================================================
  const standalonePath = path.join(ROOT, 'dist-standalone', 'index.html');
  let standaloneOk = false;
  let standaloneDetails = { exists: false };
  if (fs.existsSync(standalonePath)) {
    const html = fs.readFileSync(standalonePath, 'utf8');
    const scriptCloseMatches = html.match(/<\/script>/gi) || [];
    const externalScripts = html.match(/<script[^>]+src=/gi) || [];
    const externalLinks = html.match(/<link[^>]+rel="stylesheet"/gi) || [];
    const hasTitle = html.includes(`Seawave V${version}`);
    standaloneOk =
      scriptCloseMatches.length === 1 &&
      externalScripts.length === 0 &&
      externalLinks.length === 0 &&
      hasTitle &&
      html.length > 100000;
    standaloneDetails = {
      exists: true,
      bytes: html.length,
      scriptCloseCount: scriptCloseMatches.length,
      externalScriptCount: externalScripts.length,
      externalStylesheetCount: externalLinks.length,
      hasV461Title: hasTitle,
    };
  }
  record(report.unitTests, 'A01_standalone_html_audit', standaloneOk, standaloneDetails);

  // =========================================================================
  // 5B. A13 — Vercel Deployment Config & Local Preview Bundle Static Audit
  // =========================================================================
  const vercelJsonPath = path.join(ROOT, 'vercel.json');
  const previewHtmlPath = path.join(ROOT, 'dist', 'preview.html');
  const versionJsonPath = path.join(ROOT, 'dist', 'version.json');
  let a13StaticOk = false;
  let a13Details = {};
  if (
    fs.existsSync(vercelJsonPath) &&
    fs.existsSync(previewHtmlPath) &&
    fs.existsSync(versionJsonPath)
  ) {
    const vj = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf8'));
    const ver = JSON.parse(fs.readFileSync(versionJsonPath, 'utf8'));
    const pHtml = fs.readFileSync(previewHtmlPath, 'utf8');
    a13StaticOk =
      vj.outputDirectory === 'dist' &&
      typeof vj.buildCommand === 'string' &&
      vj.buildCommand.includes('build-preview.mjs') &&
      !vj.buildCommand.includes('VITE_STANDALONE') &&
      ver.version === version &&
      pHtml.includes(version) && (pHtml.match(/camera=C6/g) || []).length === 6 && pHtml.includes('debugView=46') && pHtml.includes('debugView=47') && pHtml.includes('debugView=48') && pHtml.includes('debugView=49') && pHtml.includes('debugView=50') && pHtml.includes('hour=') &&
      ['C0','C7','C8','C9','C10','C11'].every(id => pHtml.includes('camera='+id));
    a13Details = {
      vercelBuildCommand: vj.buildCommand,
      vercelOutputDirectory: vj.outputDirectory,
      distVersionJson: ver,
      previewHtmlBytes: pHtml.length,
    };
  }
  record(report.unitTests, 'A13_vercel_static_config_and_preview_bundle', a13StaticOk, a13Details);

  // =========================================================================
  // 6. Real Browser WebGL2 Integration Tests (A01, A04, A06, M2, A07, A09, A10, A13 local)
  // =========================================================================
  if (!skipBrowser) {
    const browserScript = path.join(ROOT, 'scripts', 'browser-verify-coast.py');
    if (fs.existsSync(browserScript)) {
      const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
      const pyOut = execFileSync(python, [browserScript, ROOT], {
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const browserRes = JSON.parse(pyOut);
      report.browserTests = browserRes;
      for (const [k, v] of Object.entries(browserRes.checks || {})) {
        const tag = v.passed ? 'PASS' : 'FAIL';
        console.log(`[${tag}] browser:${k}`);
        if (!v.passed) {
          report.passed = false;
          report.failures.push({ name: `browser:${k}`, details: v });
        }
      }
    } else {
      console.log('[INFO] scripts/browser-verify-coast.py not found; ran unit checks only.');
    }
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (outJsonPath) {
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
  fs.writeFileSync(outJsonPath, JSON.stringify(report, null, 2));
}

if (!report.passed) {
  console.error(`\nSeawave test suite FAILED (${report.failures.length} failure(s)).`);
  process.exit(1);
}
console.log('\nSeawave test suite PASSED.');
