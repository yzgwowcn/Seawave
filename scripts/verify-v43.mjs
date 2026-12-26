/** Requires Playwright and WebGL2 with EXT_color_buffer_float. Run after npm run build. */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { preview } from 'vite';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = resolve(process.argv[2] || 'releases/V4.3');
await mkdir(dir + '/screenshots', { recursive: true });
const server = await preview({ preview: { host: '127.0.0.1', port: 4193, strictPort: true }, logLevel: 'error' });
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.SEAWAVE_BROWSER || undefined,
    args: ['--enable-gpu','--force-high-performance-gpu']});
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() === 'error' || /INVALID_|GL_INVALID|shader error/i.test(m.text())) errors.push(m.text());
  });
  await page.goto('http://127.0.0.1:4193/?capture=1&quality=high&weather=sunny&camera=C2&seed=4201');
  const check = () => assert.equal(errors.length, 0, errors.slice(0, 3).join('\n'));
  const save = async (name, view) => {
    const png = await page.evaluate(id => {
      const api = window.__SEAWAVE_CAPTURE__;
      api.setDebugView(id);
      api.stepFrames(1,0);
      return window.__SEAWAVE__.experience.renderer.instance.domElement.toDataURL();
    }, view);
    check();
    await writeFile(dir+'/screenshots/'+name+'.png', Buffer.from(png.split(',')[1],'base64'));
  };
  await page.evaluate(() => window.__SEAWAVE_CAPTURE__.stepFrames(90));
  check();
  await save('sunny-C2',0);
  await save('caustics-46',46);
  await page.evaluate(() => {
    const api = window.__SEAWAVE_CAPTURE__;
    api.setDebugView(0);
    api.setCustomCamera([6.35,1.24,3.45],[7.4,.18,-.4],38);
    api.stepFrames(2);
  });
  await save('rock-detail',0);
  await page.evaluate(() => {
    const api = window.__SEAWAVE_CAPTURE__;
    api.setCustomCamera([2.4,3.8,4.2],[1.4,0,3.2],42);
    api.stepFrames(2);
  });
  await save('shallow',0);
  await page.evaluate(() => window.__SEAWAVE__.experience.weather.setOverride('enableCaustics',false));
  await save('shallow-off',0);
  await page.evaluate(() => window.__SEAWAVE__.experience.weather.setOverride('enableCaustics',true));
  await save('shallow-46',46);
  await page.evaluate(() => {
    const api = window.__SEAWAVE_CAPTURE__;
    api.setDebugView(0);
    api.setCamera('C1');
    api.stepFrames(15);
  });
  await save('sunny-C1',0);
  await page.evaluate(() => {
    const api = window.__SEAWAVE_CAPTURE__;
    api.setWeather('windy',0);
    api.setCamera('C2');
    api.reset(4201);
    api.stepFrames(120);
  });
  await save('windy-C2',0);
  await save('reflection-47',47);
  await save('impact-39',39);
  await page.evaluate(() => {
    const api = window.__SEAWAVE_CAPTURE__;
    api.setCamera('C3');
    api.setDebugView(0);
    api.stepFrames(30);
  });
  await save('windy-C3',0);
  const results = await page.evaluate(() => {
    const api = window.__SEAWAVE_CAPTURE__, exp = window.__SEAWAVE__.experience;
    const ci = exp.coastalInteraction, r = exp.renderer.instance, s = ci.response;
    const read = (rt, ArrayType) => {
      const a = new ArrayType(4*rt.width*rt.height);
      r.readRenderTargetPixels(rt,0,0,rt.width,rt.height,a);
      return a;
    };
    const energy = () => {
      const data = read(s.current,Uint16Array);
      let cells = 0, peak = 0, squared = 0;
      for (let i = 0; i < data.length; i+=4) {
        const v = data[i] & 32767;
        if (v >= 31744) throw Error('Nonfinite height');
        const h = v < 1024 ? v*2**-24 : (1024+(v%1024))*2**((v>>10)-25);
        if (h > 0.0001) cells++;
        peak = Math.max(peak,h);
        squared += h*h;
      }
      return {cells, peak, squared};
    };
    const natural = energy();
    api.setWeather('sunny',0);
    ci.setSyntheticPulse({enabled:true,eta:0.02,dirX:0,dirZ:1,speed:0,rise:0});
    api.reset(4201);
    api.stepFrames(8);
    const calm = energy();
    const light = read(s.focus,Uint8Array);
    let focused = 0;
    for (let i=0; i<light.length; i+=4) if (light[i]>64) focused++;
    ci.setSyntheticPulse({enabled:true,eta:0.02,dirX:0,dirZ:1,speed:1.8,rise:.45});
    api.stepFrames(8);
    const pulse = energy();
    const prev = read(s.current,Uint16Array);
    api.stepFrames(3,0);
    const frozen = read(s.current,Uint16Array).every((v,i)=>v===prev[i]);
    ci.setSyntheticPulse({enabled:true,eta:0.02,dirX:0,dirZ:1,speed:0,rise:0});
    api.stepFrames(22);
    const propagated = energy();
    api.stepFrames(240);
    const decayed = energy();
    api.setQuality('low');
    api.stepFrames(2);
    const fallback = !ci.outputs.waves && !ci.outputs.irradiance;
    api.setQuality('medium');
    api.stepFrames(2);
    const resumed = !!ci.outputs.waves && !!ci.outputs.irradiance;
    return {gpu:api.getTelemetry().perf.webglRenderer,natural,focused,calm,pulse,frozen,propagated,decayed,fallback,resumed};
  });
  check();
  console.log(results);
  assert.ok(results.focused>100 && results.calm.peak===0 && results.pulse.peak>0.001);
  assert.ok(results.propagated.cells>results.pulse.cells && results.natural.cells>0);
  assert.ok(results.frozen && results.decayed.squared < results.pulse.squared*.02);
  assert.ok(results.fallback && results.resumed);
  await writeFile(dir+'/response.json',JSON.stringify(results,null,2)+'\n');
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
