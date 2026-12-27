import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const stage=process.argv[2]||'after';
assert.ok(['before','after','vegetation'].includes(stage));
const folder='releases/V4.6.1/'+stage;
await mkdir(folder,{recursive:true});
const b=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try{
 const p=await b.newPage({viewport:{width:1280,height:720}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
 await p.goto(pathToFileURL(stage==='before'?'releases/V4.6/seawave_live_v4_6.html':'dist-standalone/index.html').href+'?capture=1&quality=high&seed=4201');
 for(const [cam,w,frames=24] of [['C10','sunny'],['C7','sunny'],['C8','sunset'],['C8','sunny'],['leaf','sunny'],['leaf','rainy'],['C7','overcast'],['C9','windy'],['C7','storm',120],['C10','storm',90],['C0','storm',120],['C0','windy',90]]){
  const png=await p.evaluate(({cam,w,frames})=>{
    const a=window.__SEAWAVE_CAPTURE__,o=window.__SEAWAVE__;
    o.setLightningEnabled(false);a.setWeather(w,0);a.reset(4201);
    if(cam==='leaf')a.setCustomCamera([-1.8,3.08,17.15],[-2.86,2.97,15.87],46);
    else a.setCamera(cam);
    a.stepFrames(frames,1/30);
    return o.experience.renderer.instance.domElement.toDataURL();
  },{cam,w,frames});
  assert.equal(errors.length,0,errors.join('\n').slice(0,1800));
  await writeFile(folder+'/'+cam+'-'+w+'.png',Buffer.from(png.split(',')[1],'base64'));
  console.log(cam,w);
 }
}finally{await b.close()}
