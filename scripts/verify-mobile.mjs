// Check the Vercel build locally or pass the deployed site URL as the first argument.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {preview} from 'vite';
const {chromium} = createRequire(import.meta.url)('playwright');
const server=process.argv[2]?null:await preview({preview:{host:'127.0.0.1',port:4175}});
const base=process.argv[2] || server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,
  args:['--enable-gpu','--force-high-performance-gpu']});
try {
  await mkdir('.vite/qa',{recursive:true});
  const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:3,hasTouch:true,isMobile:true,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  page.setDefaultTimeout(60000);
  await page.goto(new URL('preview.html',base).href);
  assert.equal(await page.locator('a[href*="mobileTest="]').count(),4);
  await page.getByText('晴天 · 自动').first().click();
  const ready=()=>page.waitForFunction(()=>window.__SEAWAVE__?.experience?.renderFrameId>=90);
  await ready();
  const hud=page.locator('.sw-mobile-hud');
  const summary=await hud.innerText();
  console.log(summary);
  assert.match(summary,/自动/);
  assert.match(summary,/P95/);
  await page.screenshot({path:'.vite/qa/sunny.png',scale:'css'});
  await hud.getByText('详情').click();
  assert.match(await hud.innerText(),/GPU/);
  await hud.getByText('精简').click();
  await page.locator('.sw-time-button').click();
  await page.locator('[data-event=night]').click();
  assert.equal(await page.locator('.sw-clock strong').innerText(),'21:00');
  await page.locator('[data-close]').click();
  await page.locator('summary.sw-icon-btn').click();
  await page.getByText('性能 (F)').click();
  assert.ok(!await hud.isVisible());
  await page.setViewportSize({width:844,height:390});
  await page.waitForFunction(()=>window.__SEAWAVE__.experience.camera.instance.aspect>2);
  await page.setViewportSize({width:360,height:780});
  await page.goto(new URL('?weather=storm&mobileTest=2&fps=1',base).href);
  await ready();
  console.log(await hud.innerText());
  assert.match(await hud.innerText(),/固定 · 清晰/);
  await page.screenshot({path:'.vite/qa/storm.png',scale:'css'});
  await page.goto(new URL('?background=1&fps=1&weather=sunset',base).href);
  await ready();
  console.log(await hud.innerText());
  assert.match(await hud.innerText(),/背景[\s\S]+20 FPS/);
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  await server?.close();
}
