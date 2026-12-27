import { createRequire } from 'node:module';
import { mkdir,writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const folder=process.argv[2] || 'releases/V4.7.1/screenshots';
const quality=process.argv[3] || 'high';
await mkdir(folder,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,
  args:['--enable-gpu','--force-high-performance-gpu']});
try {
  const p=await browser.newPage({viewport:{width:1280,height:720}});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
  const url=pathToFileURL('dist-standalone/index.html').href+'?quality='+quality+'&seed=4201';
  await p.goto(url+'&capture=1');
  const cases=[
    ['dawn',6.35],['sunrise',6.97,'sunny',65],['noon',12.82],['evening',17.5],
    ['sunset',18.62],['blue',19.15],['night',22],['rain-night',22,'rainy'],
    ['wind',17.5,'windy'],['cloud',17.5,'overcast'],['rain',17.5,'rainy'],['storm',17.5,'storm'],
    ['cumulus',16,'sunny',249,'C6'],['cirrus',18.5,'sunset',265,'C6'],
    ['broken',18.62,'windy'],['shower',18.62,'rainy']
  ];
  const stats=[];
  for(const [name,hour,weather='sunny',heading=249,cam='C10'] of cases) {
    const result=await p.evaluate(({name,hour,weather,heading,cam,i})=>{
      const a=window.__SEAWAVE_CAPTURE__,o=window.__SEAWAVE__;
      a.setCamera(cam);
      a.setWeather(weather,0);
      o.setLightningEnabled(false);
      a.reset(4201);
      const instantMs=Date.parse('2026-03-21T00:00:00+08:00')+hour*3600000;
      o.setSceneFrame({instantMs,latitude:18.23,longitude:109.64,heading});
      a.stepFrames(12,1/30);
      const source=o.experience.renderer.instance.domElement;
      const png=source.toDataURL();
      const sheet=window.sheet??=document.createElement('canvas');
      if(!i){sheet.width=1280;sheet.height=720;}
      const ctx=sheet.getContext('2d');
      const x=(i%4)*320,y=Math.floor(i/4)*180;
      ctx.drawImage(source,x,y,320,180);
      const bytes=ctx.getImageData(x,y,320,180).data;
      let l=0;
      for(let j=0;j<bytes.length;j+=4) l+=.2126*bytes[j]+.7152*bytes[j+1]+.0722*bytes[j+2];
      ctx.fillStyle='#0009';ctx.fillRect(x,y,78,17);
      ctx.fillStyle='#fff';ctx.font='12px sans-serif';ctx.fillText(name,x+6,y+12);
      return {png,avg:l/57600,elevation:o.state.sunElevation,azimuth:o.state.sunAzimuth};
    },{name,hour,weather,heading,cam,i:stats.length});
    assert.equal(errors.length,0,errors.join('\n').slice(0,2500));
    const {png,...data}=result;
    assert.ok(data.avg>1 && data.avg<242,name+' luminance '+data.avg);
    await writeFile(folder+'/'+name+'.png',Buffer.from(png.split(',')[1],'base64'));
    stats.push({name,hour,weather,heading,cam,...data});
    console.log(name,data.avg.toFixed(1));
  }
  assert.ok(stats[6].avg<stats[5].avg && stats[5].avg<stats[2].avg);
  const sheet=await p.evaluate(()=>window.sheet.toDataURL());
  await writeFile(folder+'/sheet.png',Buffer.from(sheet.split(',')[1],'base64'));
  await writeFile(folder+'/frames.json',JSON.stringify(stats,null,2)+'\n');
  await p.goto(url+'&hour=17.5');
  await p.waitForFunction(()=>window.__SEAWAVE__?.experience.renderFrameId>2);
  await p.locator('.sw-time-button').click();
  await p.screenshot({path:folder+'/controls.png'});
  await p.locator('[data-event=night]').click();
  await p.locator('[data-weather=windy]').click();
  assert.equal(await p.locator('.sw-clock strong').innerText(),'21:00');
  await p.locator('[data-play]').click();
  await p.waitForFunction(()=>document.querySelector('.sw-clock strong').textContent!=='21:00');
  await p.locator('.sw-hours').fill('720');
  assert.equal(await p.locator('[data-play]').innerText(),'播放');
  await p.locator('[data-reset]').click();
  assert.equal(await p.evaluate(()=>window.__SEAWAVE__.experience.solar.frame),null);
  assert.deepEqual(errors,[]);
  console.log('UI OK');
} finally {await browser.close();}
