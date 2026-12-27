import {createRequire} from 'node:module';
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {preview} from 'vite';

const server=await preview({preview:{host:'127.0.0.1',port:4192,strictPort:true},logLevel:'error'});
try{
  // Run asynchronously so Vite can answer the test requests.
  const {promisify}=await import('node:util');
  const {execFile}=await import('node:child_process');
  console.log((await promisify(execFile)(process.execPath,['scripts/check-preview.mjs','http://127.0.0.1:4192'])).stdout);
}finally{server.httpServer.close()}

const {chromium}=createRequire(import.meta.url)('playwright');
const b=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER});
try{
 const p=await b.newPage({viewport:{width:1280,height:850}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 const {readFile}=await import('node:fs/promises');
 // Serve the local comparison assets from one origin for pixel readback.
 await p.route('http://localhost/**',async route=>{
   const name=new URL(route.request().url()).pathname.slice(1);
   if(!/^(compare\.html|(swash|baseline)\/[a-zA-Z0-9-]+\.png)$/.test(name))return route.abort();
   await route.fulfill({body:await readFile('releases/V4.6/'+name),contentType:name.endsWith('png')?'image/png':'text/html; charset=utf-8'});
 });
 await p.goto('http://localhost/compare.html');
 const data=await p.evaluate(async()=>{
   const c=document.createElement('canvas');
   c.width=650;c.height=73;
   const ctx=c.getContext('2d',{willReadFrequently:true});
   function brightFraction(img){
     ctx.drawImage(img,395,267,650,73,0,0,650,73);
     const pixels=ctx.getImageData(0,0,650,73).data;
     let bright=0;
     for(let i=0;i<pixels.length;i+=4){
       if(.21*pixels[i]+.72*pixels[i+1]+.07*pixels[i+2]>95)bright++;
     }
     return +(bright/(650*73)).toFixed(5);
   }
   const report={pairs:0,storm:[]};
   for(const button of document.querySelectorAll('#scenes button')){
     button.click();
     for(const frame of document.querySelectorAll('#frames button')){
       frame.click();
       const [old,next]=['old','next'].map(id=>document.getElementById(id));
       await Promise.all([old.decode(),next.decode()]);
       if(old.naturalWidth!==next.naturalWidth||old.naturalHeight!==next.naturalHeight)throw Error(next.src);
       report.pairs++;
       if(next.src.includes('storm-C7'))report.storm.push({time:frame.textContent,before:brightFraction(old),after:brightFraction(next)});
     }
   }
   return report;
 });
 assert.deepEqual(errors,[]);
 assert.equal(data.pairs,32);
 console.log(JSON.stringify(data));
 await writeFile('releases/V4.6/compare.json',JSON.stringify(data,null,2)+'\n');
}finally{await b.close()}
