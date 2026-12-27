/** Run after the Vercel build. Uses Node Playwright and a local WebGL2 browser. */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { preview } from 'vite';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = resolve(process.argv[2] || 'releases/V4.5.1');
await mkdir(dir + '/screenshots', { recursive: true });
const server = await preview({ preview: { host: '127.0.0.1', port: 4194, strictPort: true }, logLevel: 'error' });
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.SEAWAVE_BROWSER || undefined,
    args: ['--enable-gpu','--force-high-performance-gpu']});
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() === 'error' || /INVALID_|GL_INVALID|shader error/i.test(m.text())) errors.push(m.text());
  });
  const check = () => assert.equal(errors.length, 0, errors.slice(0, 3).join('\n'));
  const start = async params => {
    await page.goto('http://127.0.0.1:4194/?capture=1&weather=sunny&camera=C6&seed=4401&'+params);
    await page.evaluate(()=>window.__SEAWAVE__.setLightningEnabled(false));
    check();
  };
  const save = async (name,weather,steps=30,camera='C6') => {
    const data = await page.evaluate(({weather,steps,camera})=>{
      const api=window.__SEAWAVE_CAPTURE__, exp=window.__SEAWAVE__.experience;
      if (weather) {api.setWeather(weather,0); api.reset(4401);}
      api.setCamera(camera);
      api.stepFrames(steps);
      const canvas=exp.renderer.instance.domElement;
      const c=document.createElement('canvas');
      c.width=128;c.height=72;
      const ctx=c.getContext('2d');
      ctx.drawImage(canvas,0,0,128,72);
      const pix=ctx.getImageData(0,0,128,38).data;
      let sum=0,sq=0;
      for(let i=0;i<pix.length;i+=4) {
        const y=(pix[i]*.21+pix[i+1]*.72+pix[i+2]*.07);
        sum+=y;sq+=y*y;
      }
      const avg=sum/(pix.length/4);
      return {png:canvas.toDataURL(),avg,std:Math.sqrt(sq/(pix.length/4)-avg*avg),
        shared:exp.ocean.material.uniforms.uCloudMap.value===exp.clouds.texture,
        size:[exp.clouds.target.width, exp.clouds.target.height],motion:exp.weather.cloudMotion.toArray()};
    },{weather,steps,camera});
    check();
    const {png,...stats} = data;
    console.log(name,stats.avg.toFixed(1),stats.std.toFixed(1));
    await writeFile(dir+'/screenshots/'+name+'.png',Buffer.from(png.split(',')[1],'base64'));
    assert.ok(stats.std>1 && stats.avg>2 && stats.shared);
    return stats;
  };
  await start('quality=high');
  const report={};
  for(const w of ['sunny','windy','overcast','rainy','storm','sunset']) report[w]=await save(w,w);
  await save('sunny-C0','sunny',30,'C0');
  // Compare the exact same frozen storm using different diffuse fill.
  // A sky-only crop excludes changes caused by reflection and whitecaps.
  report.underlight = await page.evaluate(()=>{
    const api=window.__SEAWAVE_CAPTURE__, exp=window.__SEAWAVE__.experience;
    api.setWeather('storm',0);
    api.setCamera('C6');
    api.stepFrames(1);
    const sky = document.createElement('canvas');
    sky.width=128; sky.height=40;
    const ctx=sky.getContext('2d',{willReadFrequently:true});
    function sample(value) {
      exp.weather.setCloudParameter('fill',value);
      api.stepFrames(1,0);
      ctx.drawImage(exp.renderer.instance.domElement,0,0,1280,400,0,0,128,40);
      const pix=ctx.getImageData(0,0,128,40).data;
      let sum=0;
      for(let i=0;i<pix.length;i+=4) sum+=pix[i]*.21+pix[i+1]*.72+pix[i+2]*.07;
      return sum/(pix.length/4);
    }
    const original=exp.weather.state.cloudProfile.fill;
    const low=sample(.55), preset=sample(original), high=sample(1.55);
    api.setWeather('sunny',0);
    return {low,preset,high};
  });
  assert.ok(report.underlight.low < report.underlight.preset && report.underlight.preset < report.underlight.high);
  report.transition = await page.evaluate(()=>{
    const exp=window.__SEAWAVE__.experience, api=window.__SEAWAVE_CAPTURE__;
    const ws=exp.weather;
    const initial=ws.captureSnapshot();
    const position=()=>ws.cloudMotion.toArray();
    const snap=()=>JSON.stringify([position(),ws.state.cloudProfile,ws.state.cloudCoverage]);
    const before=snap();
    api.setWeather('storm',8);
    const seamless=before===snap();
    for(let i=0;i<240;i++) ws.update(1/60);
    const mid=ws.state.cloudProfile.base;
    const partial=snap();
    api.setWeather('sunset',4);
    const interrupted=partial===snap();
    api.stepFrames(2,0);
    const frozen=partial===snap();
    for(let i=0;i<241;i++) ws.update(1/60);
    const finalBase=ws.state.cloudProfile.base;
    ws.restoreSnapshot(initial);
    const restored=before===snap();
    return {seamless,interrupted,frozen,restored,mid,finalBase};
  });
  report.freeze = await page.evaluate(()=>{
    const exp=window.__SEAWAVE__.experience, api=window.__SEAWAVE_CAPTURE__;
    const ws=exp.weather, c=exp.clouds, r=exp.renderer.instance;
    const read=()=>{
      const a=new Uint16Array(128*48*4);
      r.readRenderTargetPixels(c.target,Math.floor(c.target.width/2)-64,Math.floor(c.target.height*.28),128,48,a);
      return a;
    };
    api.setWeather('windy',0);
    api.stepFrames(1);
    const first=read();
    api.stepFrames(3,0);
    const held=read().every((v,i)=>v===first[i]);
    api.stepFrames(30);
    const changed=read().filter((v,i)=>v!==first[i]).length;
    ws.setOverride('cloudSpeed',0);
    api.stepFrames(1);
    const still=read();
    api.stepFrames(5);
    const stopped=read().every((v,i)=>v===still[i]);
    ws.setOverride('cloudCoverage',0);
    api.stepFrames(1);
    const hidden=!c.mesh.visible && exp.ocean.material.uniforms.uCloudMap.value!==c.texture;
    return {held,changed,stopped,hidden};
  });
  const {held,changed,stopped,hidden}=report.freeze;
  assert.ok(held && changed>100 && stopped && hidden, JSON.stringify(report.freeze));
  const t=report.transition;
  assert.ok(t.seamless && t.interrupted && t.frozen && t.restored && t.mid<1280 && t.mid>480 && t.finalBase===1610);
  await page.evaluate(()=>window.__SEAWAVE_CAPTURE__.setQuality('medium'));
  report.medium=await save('medium-windy','windy');
  await page.evaluate(()=>window.__SEAWAVE_CAPTURE__.setQuality('low'));
  report.low=await save('low-storm','storm');
  assert.ok(report.low.size[0]<report.medium.size[0] && report.medium.size[0]<report.sunny.size[0]);
  await start('quality=low&forceNoFloatRT=1');
  report.encoded=await save('rgba8-sunset','sunset');
  await page.goto('http://127.0.0.1:4194/?quality=medium&weather=sunny');
  await page.getByRole('button',{name:'观云',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__SEAWAVE__.experience.camera.captureSnapshot().fixedPreset),'C6');
  await page.getByRole('button',{name:'回到海面'}).click();
  assert.equal(await page.evaluate(()=>window.__SEAWAVE__.experience.camera.captureSnapshot().fixedPreset),'C10');
  await page.keyboard.press('d');
  await page.getByText('体积云与风场 Clouds',{exact:true}).click();
  await page.getByText('云底补光',{exact:true}).waitFor({state:'visible'});
  await page.getByText('平流速度倍率',{exact:true}).waitFor({state:'visible'});
  const speed = page.getByText('平流速度倍率',{exact:true});
  const box = await speed.boundingBox();
  assert.ok(box && box.y>=0 && box.y+box.height<720);
  await page.getByText('环境与画质 System',{exact:true}).click({timeout:5000});
  await page.getByText('启用闪电',{exact:true}).scrollIntoViewIfNeeded();
  const endBox=await page.getByText('启用闪电',{exact:true}).boundingBox();
  assert.ok(endBox && endBox.y<720);
  report.controls=true;
  check();
  await writeFile(dir+'/clouds.json',JSON.stringify(report,null,2)+'\n');
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
