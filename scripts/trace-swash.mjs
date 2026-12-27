// Node 22.18+ and Playwright. Readbacks are only used for offline diagnostics.
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {getBeachMeshHeightCPU} from '../src/ocean/CoastLayout.ts';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const old=process.argv.includes('--baseline');
const folder='releases/V4.6/'+(old?'baseline':'swash');
await mkdir(folder,{recursive:true});
const b=await chromium.launch({executablePath:process.env.SEAWAVE_BROWSER,args:['--enable-gpu','--force-high-performance-gpu']});
try {
 const p=await b.newPage({viewport:{width:1280,height:720}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.on('console',m=>{if(m.type()==='error'||/INVALID_|shader error/i.test(m.text()))errors.push(m.text())});
 const file=old?'releases/V4.5.1/seawave_live_v4_5_1.html':'dist-standalone/index.html';
 await p.goto(pathToFileURL(file).href+'?capture=1&quality=high&seed=4201');
 const xs=[-8,-4,0,4,8];
 const bed=xs.map(x=>Array.from({length:128},(_,j)=>getBeachMeshHeightCPU(x,4+(j+.5)*5/128)));
 for(const weather of ['storm','sunny','sunset','windy']){
  for(const hz of old||weather!=='sunny'?[30]:[30,60,120]){
   const result=await p.evaluate(({weather,bed,xs,old,hz})=>{
    const a=window.__SEAWAVE_CAPTURE__,o=window.__SEAWAVE__,e=o.experience;
    o.setLightningEnabled(false);a.setWeather(weather,0);a.reset(4201);a.setCamera('C10');
    const r=e.renderer.instance,gl=r.getContext(),shots={},rows=[];
    function strip(rt,x0,w,z0,h){
      const prev=r.getRenderTarget();r.setRenderTarget(rt);
      const start=Math.floor((4-z0)*rt.height/h),n=rt.height-start;
      const byte=gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE)===gl.UNSIGNED_BYTE;
      const buf=byte?new Uint8Array(n*4):new Float32Array(n*4);
      const cols=xs.map(x=>{
        gl.readPixels(Math.floor((x-x0)*rt.width/w),start,1,n,gl.RGBA,byte?gl.UNSIGNED_BYTE:gl.FLOAT,buf);
        return Array.from({length:128},(_,j)=>{
          const off=4*(Math.floor((4+(j+.5)*5/128-z0)*rt.height/h)-start);
          return Array.from(buf.subarray(off,off+4),v=>byte?v/255:v);
        });
      });
      r.setRenderTarget(prev);return cols;
    }
    for(let i=1;i<=hz*12;i++){
      const snap=hz===30&&[30,90,180,270,360].includes(i);
      e.stepManualFrame(1/hz,snap);
      if(snap)shots[i]=r.domElement.toDataURL();
      if(i%(hz/30)!==0)continue;
      const surface=strip(e.coastalInteraction.surfaceCurrRT,-12,24,-7,16);
      const foam=strip(e.ocean.foam.pingRT,-80,160,-144,160);
      const mem=old?null:strip(e.shoreline.swash.front,-12,24,4,5);
      for(let k=0;k<xs.length;k++){
        let edge=[0,0,0,0];
        for(let j=0;j<128;j++){
          const z=4+(j+.5)*5/128,depth=surface[k][j][0]-bed[k][j];
          if(depth>0)edge[0]=z;
          if((mem?.[k][j][0]??0)>.08)edge[1]=z;
          if((mem?.[k][j][1]??0)>.08)edge[2]=z;
          if(depth>0&&foam[k][j][0]>.2)edge[3]=z;
        }
        rows.push([i*30/hz,xs[k],...edge.map(v=>v?v.toFixed(3):'')].join(','));
      }
    }
    return {shots,rows,err:gl.getError()};
   },{weather,bed,xs,old,hz});
   assert.equal(errors.length,0,errors.join('\n').slice(0,1800));
   assert.equal(result.err,0);
   for(const [i,png] of Object.entries(result.shots))await writeFile(folder+'/'+weather+'-'+i+'.png',Buffer.from(png.split(',')[1],'base64'));
   await writeFile(folder+'/'+weather+'-'+hz+'.csv',['frame30,x,waterZ,filmZ,wetZ,foamHistoryZ',...result.rows].join('\n')+'\n');
   console.log(weather,hz,result.rows.at(-1));
  }
 }
}finally{await b.close()}
