import {createRequire} from 'node:module';
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {preview} from 'vite';
const dir='releases/V4.6.1/';
const server=await preview({preview:{host:'127.0.0.1',port:4192,strictPort:true},logLevel:'error'});
try{
  const {stdout}=await promisify(execFile)(process.execPath,['scripts/check-preview.mjs','http://127.0.0.1:4192']);
  console.log(stdout);
}finally{server.httpServer.close()}
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try{
 const p=await browser.newPage({viewport:{width:1280,height:720}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
 await p.goto(pathToFileURL(dir+'compare.html').href);
 const pairs=await p.evaluate(async()=>{
   let count=0;
   for(const scene of document.querySelectorAll('#scenes button')){
     scene.click();
     for(const weather of document.querySelectorAll('#frames button')){
       weather.click();
       await Promise.all([...document.images].map(im=>im.decode()));
       if([...document.images].some(im=>im.naturalWidth!==1280))throw Error('invalid dimensions');
       count++;
     }
   }
   return count;
 });
 assert.equal(pairs,12);
 await p.goto(pathToFileURL(dir+'seawave_live_v4_6_1.html').href+'?capture=1&quality=high&seed=4201&camera=C11');
 const report=await p.evaluate(()=>{
   const a=window.__SEAWAVE_CAPTURE__,o=window.__SEAWAVE__,e=o.experience;
   const r=e.renderer.instance,s=e.seaSpray,plants=e.shoreline.plants;
   o.setLightningEnabled(false);a.setWeather('sunny',0);a.reset(4201);a.stepFrames(4);
   const cam=a.getCameraMetadata().preset, sunnyOff=!s.mesh.visible;
   const levels=[0,1,2].map(l=>plants.batches.filter(b=>b.level===l).length);
   const instances=plants.batches.reduce((n,b)=>n+b.geo.instanceCount,0);
   const valid=plants.batches.every(({geo,ranges})=>ranges.every(({start,count})=>
     count>0&&count%3===0&&start+count<=geo.index.count));
   function jets(){
     const gl=r.getContext(),target=s.front,prev=r.getRenderTarget(),buf=new Float32Array(target.width*target.height*4);
     r.setRenderTarget(target);
     gl.readPixels(0,0,target.width,target.height,gl.RGBA,gl.FLOAT,buf);
     r.setRenderTarget(prev);
     return buf.filter((x,i)=>i%4===3&&x>=.015);
   }
   a.setCamera('C7');a.setWeather('storm',0);a.reset(4201);
   const samples=[];
   for(let i=0;i<8;i++){a.stepFrames(15,1/30);samples.push(jets().length)}
   const before=jets(),front=s.front,wind=plants.material.uniforms.uTime.value;
   a.stepFrames(6,0);
   const after=jets();
   const frozen=front===s.front&&wind===plants.material.uniforms.uTime.value&&
     before.length===after.length&&before.every((v,i)=>v===after[i]);
   const slots=[];
   for(const tier of ['low','medium','high']){
     a.setQuality(tier);a.stepFrames(10);
     slots.push(s.mesh.visible?s.mesh.geometry.instanceCount/2:0);
   }
   a.setWeather('sunny',0);a.stepFrames(4);
   return {cam,instances,levels,valid,samples,frozen,slots,sunnyOff,cleared:!s.mesh.visible&&s.cold,
     gl:r.getContext().getError()};
 });
 console.log({pairs,...report});
 assert.deepEqual(errors,[],errors.join('\n').slice(0,1200));
 assert.ok(report.valid&&report.instances>2000&&report.cam==='C11'&&report.levels.every(v=>v>0));
 assert.ok(report.sunnyOff&&report.frozen&&report.cleared&&report.gl===0&&Math.max(...report.samples)>0);
 assert.deepEqual(report.slots,[0,4096,8192]);
 await writeFile(dir+'checks.json',JSON.stringify({pairs,...report},null,2)+'\n');
}finally{await browser.close()}
