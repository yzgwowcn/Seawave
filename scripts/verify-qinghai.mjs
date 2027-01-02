import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try {
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:3,hasTouch:true,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'});
  await mkdir('.vite/qa',{recursive:true});
  const errors=[];
  p.on('pageerror',err=>errors.push(err.message));
  p.on('console',msg=>{if(msg.type()==='error') errors.push(msg.text().slice(0,260))});
  await p.addInitScript(()=>{
    const observed={};
    window.qa=observed;
    new MutationObserver(()=>{
      if (!observed.panel && document.querySelector('#report')?.textContent) observed.panel=performance.now();
      if (!observed.canvas && document.querySelector('#sea canvas')) observed.canvas=performance.now();
    }).observe(document,{subtree:true,childList:true});
  });
  await p.goto(pathToFileURL('dist/qinghai/offline.html').href);
  await p.waitForFunction(()=>window.qa.canvas && app?.status().visible,null,{timeout:60000});
  await p.waitForTimeout(1200);
  const stats=()=>p.evaluate(()=>app.status());
  const marks=await p.evaluate(()=>window.qa);
  assert.ok(marks.panel<marks.canvas);
  const checkSun=s=>assert.ok(s.elevation>0 && s.sun.every(v=>v>.05 && v<.95));
  const sunset=await stats();
  console.log('panel then canvas',marks,'sunset',sunset);
  checkSun(sunset);
  assert.ok([30,45,60].includes(sunset.target));
  await p.screenshot({path:'.vite/qa/qinghai-sunset.png',scale:'css'});
  await p.locator('[data-i="1"]').click();
  await p.waitForTimeout(1000);
  checkSun(await stats());
  await p.screenshot({path:'.vite/qa/qinghai-dawn.png',scale:'css'});
  if (sunset.motion==='permission') {
    await p.locator('#view').click();
    await p.locator('#view').click();
    await p.waitForFunction(()=>['tracking','waiting'].includes(app.status().motion),null,{timeout:3000});
  }
  await p.evaluate(()=>{
    for(const gamma of [0,16]) window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{alpha:0,beta:35,gamma}));
  });
  await p.waitForTimeout(300);
  const moving=await stats();
  console.log('motion',moving);
  assert.ok([45,60].includes(moving.target) && Math.abs(moving.yaw+27.5)>.1);
  checkSun(moving);
  await p.locator('#view').click();
  await p.waitForTimeout(1350);
  assert.ok([45,60].includes((await stats()).target));
  await p.locator('#view').click();
  await p.locator('[data-i="3"]').click();
  await p.waitForTimeout(1000);
  assert.equal((await stats()).weather,'storm');
  await p.waitForFunction(()=>app.status().drops>0);
  await p.screenshot({path:'.vite/qa/qinghai-panel-rain.png',scale:'css'});
  assert.equal(await p.locator('#sea canvas').count(),1);
  const hidden=await p.evaluate(async()=>{
    const before=app.status().frames;
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
    const target=app.status().target;
    await new Promise(r=>setTimeout(r,2260));
    const delta=app.status().frames-before;
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    return {target,delta};
  });
  console.log('simulated hidden',hidden);
  assert.deepEqual(hidden,{target:1,delta:2});
  await p.waitForTimeout(300);
  assert.ok([30,45,60].includes((await stats()).target));
  await p.evaluate(()=>{
    const accepted=app.update(choice,100);
    if(!accepted || app.update(choice,99)) throw Error('old update accepted');
    app.destroy();
  });
  assert.equal(await p.locator('#sea canvas').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Embedded preview passed');
} finally {await browser.close()}
