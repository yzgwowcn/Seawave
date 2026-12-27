import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = process.argv[2] || 'releases/V4.4.2';
const baseline = process.argv.includes('--baseline');
const folder = dir + (baseline ? '/baseline' : '/screenshots');
await mkdir(folder,{recursive:true});
const b=await chromium.launch({executablePath: process.env.SEAWAVE_BROWSER, args:['--enable-gpu','--force-high-performance-gpu']});
try {
  const p=await b.newPage({viewport:{width:1280,height:720}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text())) errors.push(m.text())});
  const file=baseline?'releases/V4.4.1/seawave_live_v4_4_1.html':'dist-standalone/index.html';
  await p.goto(pathToFileURL(file).href+'?capture=1&quality=high&weather=sunny&camera=C2&seed=4201');
  const shot=async(name,camera,weather='sunny',debug=0,frames=60)=>{
    const image=await p.evaluate(({camera,weather,debug,frames})=>{
      const a=window.__SEAWAVE_CAPTURE__,s=window.__SEAWAVE__;
      s.setLightningEnabled(false);
      a.setDebugView(debug);
      if(frames){a.setWeather(weather,0);a.reset(4201);if(camera==='detail')a.setCustomCamera([0,2.15,10],[6.55,.1,1.1],14);else a.setCamera(camera);}
      a.stepFrames(frames||1,frames?1/60:0);
      return s.experience.renderer.instance.domElement.toDataURL();
    },{camera,weather,debug,frames});
    assert.equal(errors.length,0,errors.join('\n').slice(0,1800));
    await writeFile(folder+'/'+name+'.png',Buffer.from(image.split(',')[1],'base64'));
    console.log(name);
  };
  await shot('right','C2');
  if(!baseline)await shot('contact','C2','sunny',48,0);
  await shot('detail','detail','sunny',0,15);
  if(!baseline){
    await shot('detail-contact','detail','sunny',48,0);
    await shot('detail-later','detail','sunny',0,45);
  }
  await shot('left','C3');
  await shot('low-angle','C4');
  await shot('open','C0');
  await shot('dusk','C0','sunset');
  await shot('wind','C2','windy');
  await shot('storm-left','C3','storm');
} finally {await b.close()}

