// Run after build:standalone. Uses the same browser/GPU for both releases.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium} = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,
  args:['--enable-gpu','--force-high-performance-gpu']});
const cases = ['sunny','sunset','storm','windy','rainy','overcast'];
async function frames(path,quality) {
  const page = await browser.newPage({viewport:{width:1280,height:720}});
  await page.addInitScript(()=>{
    let seed = 4201;
    Math.random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {if (m.type()==='error') errors.push(m.text())});
  await page.goto(pathToFileURL(path).href+'?capture=1&seed=4201&quality='+quality,{timeout:90000});
  const hashes = {};
  for (const weather of quality==='auto' ? cases : ['sunny','storm']) {
    const result = await page.evaluate(weather=>{
      const a = window.__SEAWAVE_CAPTURE__, o = window.__SEAWAVE__;
      a.setWeather(weather,0);
      a.setCamera(weather==='windy'?'C6':'C10');
      o.setLightningEnabled(false);
      a.reset(4201);
      a.stepFrames(8,1/30);
      const e=o.experience;
      return {png:e.renderer.canvas.toDataURL(),tier:e.quality.currentTier,mobile:e.quality.mobileAuto};
    },weather);
    assert.ok(!result.mobile && result.png.length>10000);
    hashes[weather] = result;
  }
  await page.close();
  assert.deepEqual(errors,[]);
  return hashes;
}
try {
  for (const quality of ['auto','medium','low']) {
    const old = await frames('releases/V4.7.1/seawave_live_v4_7_1.html',quality);
    const current = await frames('dist-standalone/index.html',quality);
    const pixelCheck = await browser.newPage();
    for (const key of Object.keys(old)) {
      assert.equal(current[key].tier,old[key].tier);
      const diff=await pixelCheck.evaluate(async urls=>{
        const [a,b]=await Promise.all(urls.map(async url=>{
          const img=new Image();
          img.src=url;
          await img.decode();
          const c=document.createElement('canvas');
          c.width=img.width; c.height=img.height;
          const ctx=c.getContext('2d');
          ctx.drawImage(img,0,0);
          return ctx.getImageData(0,0,c.width,c.height).data;
        }));
        if(a.length!==b.length) throw Error('resolution changed');
        let total=0, peak=0, pixels=0;
        for(let i=0;i<a.length;i+=4){
          const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
          peak=Math.max(peak,d); total+=d; if(d)pixels++;
        }
        return {peak,pixels,mean:total/(a.length/4)};
      },[old[key].png,current[key].png]);
      console.log(quality,key,diff);
      assert.ok(diff.mean<0.01 && diff.peak<=3);
    }
    await pixelCheck.close();
  }
} finally { await browser.close(); }
