/** Production RAF benchmark. Requires Playwright and a local Chromium browser. */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { preview } from 'vite';
const { chromium } = createRequire(import.meta.url)('playwright');
const [dir = 'dist', quality = 'high', weather = 'windy', camera = 'C2', count = '300', width = '1920', height = '1080'] = process.argv.slice(2);
if (![count, width, height].every(v => Number.isSafeInteger(+v) && +v > 0)) {
  throw new Error('Frame count and viewport dimensions must be positive integers.');
}
const server = await preview({ build: { outDir: resolve(dir) }, preview: { host: '127.0.0.1', port: 4189, strictPort: true }, logLevel: 'error' });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.SEAWAVE_BROWSER || undefined,
    args: ['--enable-gpu', '--force-high-performance-gpu'],
  });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: Number(width), height: Number(height) }, deviceScaleFactor: 1 });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => {
    requestAnimationFrame(function check() {
      const exp = window.__SEAWAVE__?.experience;
      if (!exp?.renderFrameId) return requestAnimationFrame(check);
      window.firstSubmittedMs = performance.now();
    });
  });
  const hour=process.argv[9];
  const params=new URLSearchParams({quality, weather, camera, ui:'0'});
  if(hour) params.set('hour',hour);
  await page.goto('http://127.0.0.1:4189/?' + params);
  const gpu = await page.evaluate(() => window.__SEAWAVE__?.getPerformanceSnapshot().webglRenderer);
  if (!gpu || /swiftshader|llvmpipe|software/i.test(gpu)) throw Error(JSON.stringify({gpu, errors, body: await page.innerText('body')}));
  const result = await page.evaluate(async n => {
    const ocean = window.__SEAWAVE__, exp = ocean.experience, perf = exp.perfMonitor;
    ocean.setLightningEnabled(false);
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    // RAF timestamps are captured before callbacks. A synchronous compiler
    // stall can span seconds, so start warm-up only after the first submission.
    while (!window.firstSubmittedMs) await frame();
    const start = await frame();
    while ((await frame()) - start < 3000) {}
    const dt = [], cpu = [], completed = [];
    const clear = perf.clearCompletedQueue.bind(perf);
    perf.clearCompletedQueue = () => { completed.push(...perf.consumeCompletedGpuFrames()); };
    const first = exp.renderFrameId + 1;
    for (let i=0; i<n; i++) {
      await frame();
      dt.push(perf.lastFrameTimeMs);
      cpu.push(perf.lastCpuFrameTimeMs);
    }
    const end = exp.renderFrameId;
    if (end - first + 1 !== n) throw Error('Unexpected number of rendered frames');
    for (let i=0; i<10; i++) await frame();
    perf.clearCompletedQueue = clear;
    const valid = completed.filter(c => c.meta.frameId >= first && c.meta.frameId <= end);
    const s = ocean.getPerformanceSnapshot();
    const splash = exp.rockSplash.telemetry;
    const avg = a => a.length ? a.reduce((sum, v) => sum + v, 0) / a.length : null;
    dt.sort((a,b) => a-b);
    return {
      warmupMs: 3000, firstSubmittedMs: window.firstSubmittedMs, width: s.internalWidth, height: s.internalHeight,
      frames: dt.length, fps: 1000/avg(dt), p95Ms: dt[Math.ceil(n*0.95)-1],
      low1Fps: 1000/avg(dt.slice(-Math.ceil(n/100))), cpuMs: avg(cpu),
      gpuFrames: valid.length, gpuMs: avg(valid.map(c => c.totalMs)),
      passes: Object.fromEntries(Object.keys(s.gpuPasses).map(k => [k, avg(valid.map(c => c.passes[k]))])),
      calls: s.drawCalls, asyncReadbackActive: splash.asyncReadbackActive, eventP95Steps: splash.p95LatencySteps,
    };
  }, Number(count));
  console.log(JSON.stringify({browser:browser.version(), gpu, quality, weather, camera, hour, ...result, errors}));
  if (errors.length || !result.gpuFrames) process.exitCode = 1;
} finally {
  await browser?.close();
  server.httpServer.close();
}
