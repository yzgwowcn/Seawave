import {createRequire} from 'node:module';
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try {
  const p=await browser.newPage({viewport:{width:640,height:360}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  await p.goto(pathToFileURL('dist-standalone/index.html').href+'?capture=1&quality=low&camera=C10&hour=0');
  const result=await p.evaluate(()=>{
    const o=window.__SEAWAVE__,a=window.__SEAWAVE_CAPTURE__;
    const base=o.experience.solar.frame;
    const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
    ctx.canvas.width=96;ctx.canvas.height=54;
    a.stepFrames(4,1/30);
    const samples=[];
    for(let minute=0;minute<=1440;minute+=minute>=360&&minute<450||minute>=1080&&minute<1170?1:10){
      o.setSceneFrame({...base,instantMs:base.instantMs+60000*minute});
      a.stepFrames(1,0);
      ctx.drawImage(o.experience.renderer.instance.domElement,0,0,96,54);
      const data=ctx.getImageData(0,0,96,54).data;
      let sum=0;
      for(let i=0;i<data.length;i+=4) sum+=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
      samples.push({minute,mean:+(sum/5184).toFixed(2),elevation:+o.state.sunElevation.toFixed(2)});
    }
    return samples;
  });
  assert.deepEqual(errors,[]);
  await writeFile('releases/V4.7.1/day-cycle.json',JSON.stringify(result,null,2)+'\n');
  const diffs=result.slice(1).map(({mean,minute},i)=>({minute,change:Math.abs(mean-result[i].mean)/(minute-result[i].minute)})).sort((a,b)=>b.change-a.change);
  console.log(result.length,'frames. Max mean luma changes per minute',diffs.slice(0,4));
  assert.ok(result.every(r=>r.mean>2&&r.mean<240));
  assert.ok(Math.abs(result[0].mean-result.at(-1).mean)<1);
} finally {await browser.close();}
