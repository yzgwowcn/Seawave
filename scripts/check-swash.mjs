import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const dir='releases/V4.6/';
const read=async(w,hz=30,sub='swash')=>(await readFile(dir+sub+'/'+w+'-'+hz+'.csv','utf8'))
  .trim().split(/\r?\n/).slice(1).map(s=>s.split(',').map(Number));
const xs=[-8,-4,0,4,8],report={xs,transects:{}};
const span=a=>Math.max(...a)-Math.min(...a);
for(const w of ['sunny','sunset','windy','storm']){
 const old=await read(w,30,'baseline'),next=await read(w);
 assert.equal(next.length,1800);
 const travel=rows=>xs.map(x=>+span(rows.filter(r=>r[1]===x).map(r=>r[2])).toFixed(3));
 const separatedFrames=xs.map(x=>next.filter(([,col,water,film,wet])=>
   col===x&&wet>film+.10&&film>water+.05).length);
 report.transects[w]={before:travel(old),after:travel(next),separatedFrames};
 assert.ok(separatedFrames.filter(v=>v>0).length>=4);
}
const traces=await Promise.all([30,60,120].map(hz=>read('sunny',hz)));
report.maxDriftMeters=Object.fromEntries(['water','film','wet'].map((label,k)=>
 [label,+Math.max(...traces[0].map((_,i)=>span(traces.map(t=>t[i][k+2])))).toFixed(3)]));
assert.ok(report.maxDriftMeters.wet<.1);
const {chromium}=createRequire(import.meta.url)('playwright');
const b=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try{
 const p=await b.newPage({viewport:{width:960,height:540}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
 await p.goto(pathToFileURL('dist-standalone/index.html').href+'?capture=1&quality=high&seed=4201');
 report.pulse=await p.evaluate(()=>{
   const a=window.__SEAWAVE_CAPTURE__,e=window.__SEAWAVE__.experience;
   a.reset(4201);a.stepFrames(2);
   const r=e.renderer.instance,s=e.shoreline.swash,gl=r.getContext();
   // Uniform artificial high/low sea level, independent of foam and geometry.
   const surface=e.coastalInteraction.surfaceCurrRT.clone();
   function flood(value){
     const prev=r.getRenderTarget();
     r.setRenderTarget(surface);gl.clearBufferfv(gl.COLOR,0,[value,0,0,1]);r.setRenderTarget(prev);
   }
   function sample(){
     const buf=new Uint8Array(512*4);
     r.readRenderTargetPixels(s.front,0,93,512,1,buf);
     return [85,171,256,341,427].map(i=>[buf[4*i],buf[4*i+1]+buf[4*i+3]/255]);
   }
   s.reset();flood(2);s.update(r,surface.texture,0,1/30);
   const initial=sample();flood(-3);
   for(let i=0;i<10;i++)s.update(r,surface.texture,0,0);
   const paused=JSON.stringify(sample())===JSON.stringify(initial);
   const end=initial.map(()=>[0,0]);
   for(let i=1;i<=750;i++){
     s.update(r,surface.texture,0,1/30);
     sample().forEach((row,j)=>row.forEach((v,k)=>{
       if(!end[j][k] && v<.5)end[j][k]=+(i/30).toFixed(3);
     }));
   }
   s.reset();s.update(r,surface.texture,0,0);
   const clean=sample().every(a=>a.every(x=>x===0));
   surface.dispose();
   for(const w of ['rainy','sunny','storm','sunset']){a.setWeather(w,.3);a.stepFrames(24);}
   a.setQuality('low');a.stepFrames(3);
   const lowOff=e.shoreline.beachMat.uniforms.uUseSwash.value===0;
   a.setQuality('high');a.stepFrames(3);
   return {paused,clean,lowOff,restored:e.shoreline.beachMat.uniforms.uUseSwash.value===1,
     end,initial,glError:gl.getError()};
 });
 assert.deepEqual(errors,[]);
 const t=report.pulse;
 assert.ok(t.paused&&t.clean&&t.lowOff&&t.restored&&!t.glError);
 assert.ok(t.initial.every(([a,b])=>a===255&&b===255));
 assert.ok(t.end.every(([a,b])=>a>=.6&&a<=2&&b>=8&&b<=25),JSON.stringify(t));
}finally{await b.close()}
console.log(JSON.stringify(report));
await writeFile(dir+'swash.json',JSON.stringify(report,null,2)+'\n');
