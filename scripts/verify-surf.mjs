import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const b=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try {
 const p=await b.newPage({viewport:{width:1440,height:810}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
 for(const old of process.argv.includes('--both')?[true,false]:[false]){
   const folder='releases/V4.6/'+(old?'baseline':'swash');
   await mkdir(folder,{recursive:true});
   const file=old?'releases/V4.5.1/seawave_live_v4_5_1.html':'dist-standalone/index.html';
   await p.goto(pathToFileURL(file).href+'?capture=1&quality=high&seed=4201');
   for(const [weather,camera,frames,debug=0] of [
     ['storm','C7',[12,60,120,180,240,300]],['storm','C0',[90]],
     ['windy','C7',[90]],['sunset','shore',[35,115,150]],['sunny','shore',[90]],
     ...old?[]:[['sunny','shore',[90,150],49],['rainy','C7',[55]],['overcast','C10',[60]]]
   ]){
     let prev=0;
     for(const frame of frames){
       const png=await p.evaluate(({weather,camera,frame,prev,debug})=>{
         const a=window.__SEAWAVE_CAPTURE__,o=window.__SEAWAVE__;
         if(!prev){
           o.setLightningEnabled(false);a.setWeather(weather,0);a.reset(4201);a.setDebugView(debug);
           if(camera==='shore')a.setCustomCamera([-4,1.9,10.6],[.1,.1,6.6],48);
           else a.setCamera(camera);
         }
         a.stepFrames(frame-prev,1/30);
         return o.experience.renderer.instance.domElement.toDataURL();
       },{weather,camera,frame,prev,debug});
       assert.equal(errors.length,0,errors.join('\n').slice(0,1800));
       const name=(debug?'debug':weather)+'-'+camera+'-'+frame;
       await writeFile(folder+'/'+name+'.png',Buffer.from(png.split(',')[1],'base64'));
       console.log(name);prev=frame;
     }
   }
 }
}finally{await b.close()}
