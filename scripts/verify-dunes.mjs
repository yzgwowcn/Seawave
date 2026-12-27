import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = process.argv[2] || 'releases/V4.5.1';
const folder = dir + '/screenshots';
await mkdir(folder,{recursive:true});
const b=await chromium.launch({executablePath: process.env.SEAWAVE_BROWSER, args:['--enable-gpu','--force-high-performance-gpu']});
try {
  const p=await b.newPage({viewport:{width:1280,height:720}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text())) errors.push(m.text())});
  const file='dist-standalone/index.html';
  await p.goto(pathToFileURL(file).href+'?capture=1&quality=high&weather=sunny&camera=C2&seed=4201');
  const shot=async(name,camera,weather='sunny',debug=0,frames=8)=>{
    const image=await p.evaluate(({camera,weather,debug,frames})=>{
      const a=window.__SEAWAVE_CAPTURE__,s=window.__SEAWAVE__;
      s.setLightningEnabled(false);
      a.setDebugView(debug);
      if(frames){a.setWeather(weather,0);a.reset(4201);a.setCamera(camera);}
      a.stepFrames(frames||1,frames?1/60:0);
      if (s.experience.camera.captureSnapshot().fixedPreset!==camera) throw Error('camera mismatch');
      return s.experience.renderer.instance.domElement.toDataURL();
    },{camera,weather,debug,frames});
    assert.equal(errors.length,0,errors.join('\n').slice(0,1800));
    await writeFile(folder+'/'+name+'.png',Buffer.from(image.split(',')[1],'base64'));
    console.log(name);
  };
  await shot('trail','C7');
  await shot('grass','C8','sunset');
  await shot('overlook','C9','windy');
  await shot('coast','C0');
  await shot('showers','C7','rainy');
  await shot('storm-dunes','C7','storm');
  await shot('cloudy','C7','overcast');
  await p.evaluate(()=>window.__SEAWAVE_CAPTURE__.setQuality('low'));
  await shot('low-trail','C7');
  await p.evaluate(()=>window.__SEAWAVE_CAPTURE__.setQuality('high'));
  await shot('wind-trail','C7','windy');
  const motion=await p.evaluate(()=>{
    const api=window.__SEAWAVE_CAPTURE__, exp=window.__SEAWAVE__.experience;
    const pass=exp.shoreline.plants;
    const geometry=pass.group.children.map(o=>o.geometry);
    const count=geometry.reduce((n,g)=>n+g.instanceCount,0);
    const time=pass.material.uniforms.uTime.value;
    api.stepFrames(1,0);
    const stable=pass.material.uniforms.uTime.value===time;
    api.stepFrames(3,1/60);
    return {count,stable,moving:pass.material.uniforms.uTime.value>time,shadow:pass.material.uniforms.uCast.value};
  });
  assert.ok(motion.count>1000 && motion.stable && motion.moving && motion.shadow===1, JSON.stringify(motion));
  await writeFile(dir+'/plants.json',JSON.stringify(motion,null,2));
  console.log(motion);
} finally {await b.close()}
