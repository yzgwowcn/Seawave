import { createRequire } from 'node:module';
import { mkdir,writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const folder=process.argv[2] || 'releases/V4.7.1/probes';
await mkdir(folder,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,
  args:['--enable-gpu','--force-high-performance-gpu']});
try {
  const p=await browser.newPage({viewport:{width:960,height:540}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
  await p.goto(pathToFileURL('dist-standalone/index.html').href+'?capture=1&quality=high&seed=4201');
  const {out,stats}=await p.evaluate(()=>{
    const a=window.__SEAWAVE_CAPTURE__,o=window.__SEAWAVE__;
    a.setCamera('C10');
    a.setWeather('windy',0);
    a.reset(4201);
    o.setLightningEnabled(false);
    const out={},stats=[];
    const canvas=document.createElement('canvas');
    canvas.width=960;canvas.height=540;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const motion=o.experience.weather.cloudMotion;
    const cfg=o.state;
    // Probe different advected columns without moving the eye or advancing the waves.
    function draw(hour,t,debug){
      o.setSceneFrame({instantMs:Date.parse('2026-03-21T00:00:00+08:00')+hour*3600000,
        latitude:18.23,longitude:109.64,heading:249});
      a.setDebugView(debug);
      motion.set(38*cfg.cloudSpeed*t/cfg.cloudProfile.span,38*cfg.cloudSpeed*t*1.56/5400,cfg.cloudSpeed*t*.032);
      a.stepFrames(1,0);
      ctx.drawImage(o.experience.renderer.instance.domElement,0,0);
      const region=ctx.getImageData(150,222,580,64).data;
      let sum=0,min=255,max=0;
      for(let j=0;j<region.length;j+=4){
        const v=region[j];
        sum+=v;
        min=Math.min(min,v);
        max=Math.max(max,v);
      }
      return {hour,t,debug,min,max,mean:sum*4/region.length};
    }
    a.stepFrames(10,1/30);
    for(let t=0;t<=60;t+=2) stats.push(draw(14.5,t,50));
    const sorted=stats.slice().sort((a,b)=>a.mean-b.mean);
    const varied=stats.slice().sort((a,b)=>(b.max-b.min)-(a.max-a.min))[0];
    for(const [name,sample] of [['shade',sorted[0]],['edge',varied],['light',sorted.at(-1)]]){
      for(const debug of [0,50]){
        draw(sample.hour,sample.t,debug);
        out[name+'-'+debug]=canvas.toDataURL();
      }
    }
    for(const debug of [50,8]){
      stats.push(draw(22,0,debug));
      out['night-'+debug]=canvas.toDataURL();
    }
    return {out,stats};
  });
  assert.equal(errors.length,0,errors.join('\n').slice(0,1600));
  for(const [k,img] of Object.entries(out)) await writeFile(folder+'/'+k+'.png',Buffer.from(img.split(',')[1],'base64'));
  await writeFile(folder+'/transmission.json',JSON.stringify(stats,null,2)+'\n');
  const means=stats.slice(0,-2).map(s=>s.mean);
  console.log('Receiver red-channel range',Math.min(...means),Math.max(...means),'Night',stats.slice(-2));
  assert.ok(Math.max(...means)-Math.min(...means)>35);
  assert.ok(stats.at(-2).mean<2 && stats.at(-1).mean<2);
} finally {await browser.close();}
