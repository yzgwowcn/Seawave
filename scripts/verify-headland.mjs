import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const baseline=process.argv.includes('--baseline');
const out='releases/V4.6.1/headland-test/'+(baseline?'baseline':'headland');
await mkdir(out,{recursive:true});
const b=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try {
  const p=await b.newPage({viewport:{width:1280,height:720}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
  const path=baseline?'releases/V4.5/seawave_live_v4_5.html':'dist-standalone/index.html';
  const url=pathToFileURL(path).href+'?capture=1&quality=high&seed=4201';
  async function snap(weather,portrait=false){
    const {png,pose}=await p.evaluate(({weather,baseline})=>{
      const a=window.__SEAWAVE_CAPTURE__;
      window.__SEAWAVE__.setLightningEnabled(false);
      a.setWeather(weather,0);a.reset(4201);
      if(baseline){
        const y=3.2171648507247146+2.35, r=Math.PI/180;
        a.setCustomCamera([-7,y,19],[-7+Math.sin(27.5*r),y+Math.tan(-10*r),19-Math.cos(27.5*r)],61);
      }
      a.stepFrames(12);
      return {png:window.__SEAWAVE__.experience.renderer.instance.domElement.toDataURL(),pose:a.getCameraMetadata()};
    },{weather,baseline});
    assert.equal(errors.length,0,errors.join('\n').slice(0,1000));
    assert.deepEqual(pose.position,[-7,5.5672,19]);assert.equal(pose.fov,61);
    if(!baseline)assert.equal(pose.preset,'C10');
    const id=portrait?'portrait':weather;
    await writeFile(out+'/'+id+'.png',Buffer.from(png.split(',')[1],'base64'));
    if(!portrait&&weather==='sunny')await writeFile(out+'/camera.json',JSON.stringify(pose,null,2));
    console.log(id,pose.quaternion);
  }
  await p.goto(url);
  for(const w of ['sunny','sunset','windy','overcast','rainy','storm'])await snap(w);
  await p.setViewportSize({width:390,height:844});
  await p.goto(url+'&portrait=1');
  await snap('sunny',true);
}finally{await b.close()}
