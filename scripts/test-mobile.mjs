import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
const src = await readFile('src/core/MobileBudget.ts','utf8');
const {code} = await transform(src,{loader:'ts',format:'esm'});
const {MobileBudget} = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const make = (userAgent, search='', opts={}) => new MobileBudget({
  userAgent, hardwareConcurrency:4, maxTouchPoints:1, ...opts
}, new URLSearchParams(search));
assert.equal(make('Macintosh').mobile,false);
assert.equal(make('Macintosh','',{maxTouchPoints:5}).mobile,true);
assert.equal(make('Windows NT','background=1&mobileTest=2',{maxTouchPoints:10}).mobile,false);
assert.equal(make('Windows NT','mobile=1').mobile,true);
const phone=make('iPhone');
assert.equal(phone.level,1);
const feed=(b,n,dt,cpu=3,gpu=null)=>{
  for(let i=0;i<n;i++)b.observe(dt || 1/b.fps,gpu,cpu);
};
feed(phone,560);
assert.equal(phone.level,3);
assert.equal(Math.round(phone.p95),33);
feed(phone,240,1/20,32);
assert.equal(phone.level,0);
assert.equal(phone.fps,20);
assert.equal(phone.reductions,4);
feed(phone,300);
assert.equal(phone.level,0);
feed(phone,1200);
assert.equal(phone.level,3);
feed(phone,52,1/30,4,28);
assert.equal(phone.level,2);
const lite=make('Android','',{deviceMemory:2});
assert.equal(lite.level,0);
feed(lite,800);
assert.equal(lite.level,1);
const bg=make('iPhone','background=1');
feed(bg,800);
assert.equal(bg.fps,20);
assert.equal(bg.level,2);
for (const b of [bg,phone]) for(const hz of [60,90,120]) {
  b.reset();
  let frames=0;
  for(let i=0;i<5*hz;i++) if(b.due(i*1000/hz))frames++;
  assert.equal(frames,5*b.fps);
}
for(let i=0;i<4;i++){
  const b=make('Android','mobileTest='+i);
  feed(b,400,.1,65);
  assert.equal(b.level,i);
  for(const [w,h,dpr] of [[390,844,3],[932,430,3],[1024,1366,2],[320,480,1]]) {
    const {render,output}=b.ratios(w,h,dpr);
    assert.ok(render<=output && output<=dpr);
    assert.ok(w*h*render**2 <= b.mode.pixels+1);
    assert.ok(w*h*output**2 <= b.mode.outPixels+1);
  }
}
console.log('Mobile tiers, frame pacing, fallback, recovery and pixel budgets passed.');
