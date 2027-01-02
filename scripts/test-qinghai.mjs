// Targeted checks only. No full coastal simulation suite required.
import assert from 'node:assert/strict';
import {build} from 'esbuild';

async function load(entry) {
  const res=await build({entryPoints:[entry],bundle:true,write:false,format:'esm',platform:'node'});
  return import('data:text/javascript;base64,'+Buffer.from(res.outputFiles[0].contents).toString('base64'));
}
const {resolveScene}=await load('src/qinghai/scene.ts');
const {solarAngles,horizonEvents}=await load('src/environment/SolarClock.ts');
const {MobileBudget}=await load('src/core/MobileBudget.ts');
const {Tilt}=await load('src/qinghai/Tilt.ts');
const now=Date.parse('2026-03-21T18:03+08:00');
const input={dest:{lat:18.224,lon:109.512,marine:true},bundle:{
  forecast:{utc_offset_seconds:28800,
    current:{time:'2026-03-21T18:00',cloud_cover:0,wind_speed_10m:0,precipitation:0,interval:900},
    hourly:{time:['2026-03-21T18:00','2026-03-21T19:00'],cloud_cover:[30,50],
      precipitation:[0,12],wind_speed_10m:[18,36]}},
  marine:{latitude:18.223,longitude:109.52,utc_offset_seconds:28800,
    hourly:{time:['2026-03-21T18:00','2026-03-21T19:00'],wave_height:[1,1]}}}};
const live=resolveScene(input,.46,now);
assert.equal(live.frame.instantMs,now);
assert.equal(live.frame.conditions.cloudCoverage,0);
assert.equal(live.preset,'sunny');
assert.equal(live.frame.conditions.rainIntensity,0);
assert.ok(Math.abs(live.frame.conditions.waveHeight-.83)<1e-6);
assert.equal(resolveScene({...input,instantMs:NaN},.46,now).frame.instantMs,now);
const later=resolveScene({...input,instantMs:now+27*60000},.46,now);
assert.equal(later.preset,'storm');
assert.equal(later.frame.conditions.windSpeed,7.5);
assert.equal(later.frame.conditions.cloudCoverage,.4);
assert.equal(resolveScene(input,.46,now+35*60000).current,false);
assert.equal(resolveScene({...input,dest:{...input.dest,marine:false}},.46),null);
assert.equal(resolveScene({...input,bundle:{}},.46),null);
console.log('System clock, manual weather, current expiry, units, marine and fallback passed');
const rad=Math.PI/180;
let count=0;
for(const date of ['2026-03-21','2026-06-21','2026-09-23','2026-12-21']) {
  const latitude=input.dest.lat,longitude=input.dest.lon;
  const events=horizonEvents({latitude,longitude,instantMs:Date.parse(date+'T12:00+08:00')});
  for(const aspect of [360/800,390/844,430/932,844/390]){
    for(const key of ['rise','set']) for(const minutes of [1,10,45]) {
      const instantMs=events[key]+(key==='rise'?1:-1)*minutes*60000;
      const {frame}=resolveScene({...input,instantMs,bundle:{forecast:{hourly:{time:[instantMs/1000],cloud_cover:[10]}}}},aspect);
      const sun=solarAngles(instantMs,latitude,longitude);
      for (const yaw of [-3,3]) for(const pitch of [-1.6,1.6]) {
        const a=rad*(sun.azimuth-frame.heading-27.5+yaw), b=rad*sun.elevation;
        const f=rad*(-10+pitch), z=Math.cos(a)*Math.cos(b), y=Math.sin(b);
        const depth=z*Math.cos(f)+y*Math.sin(f);
        const xNdc=Math.sin(a)*Math.cos(b)/(depth*Math.tan(rad*30.5)*aspect);
        const yNdc=(y*Math.cos(f)-z*Math.sin(f))/(depth*Math.tan(rad*30.5));
        assert.ok(depth>0 && Math.abs(xNdc)<.9 && Math.abs(yNdc)<.9);
        count++;
      }
    }
  }
}
console.log(count,'sunrise/sunset screen projections passed');
const b=new MobileBudget({userAgent:'iPhone',hardwareConcurrency:6,maxTouchPoints:5});
for(const mode of ['read','active']) {
  b.setEmbedMode(mode);
  assert.equal(b.fps,mode==='read'?30:60);
  for(const hz of [60,90,120]) {
    b.reset();
    let frames=0;
    for(let i=0;i<hz*4;i++)if(b.due(i*1000/hz))frames++;
    assert.equal(frames,4*b.fps);
  }
}
for(let i=0;i<140;i++) b.observe(.025,18,4);
assert.equal(b.fps,45);
for(const hz of [60,90,120]){
  b.reset();
  let frames=0;
  for(let i=0;i<hz*4;i++) if(b.due(i*1000/hz)) frames++;
  assert.equal(frames,180);
}
b.level=3;
assert.equal(b.setEmbedMode('read'),true);
assert.equal(b.level,2);
assert.equal(b.fps,30);
for (const measured of [true,false]) {
  const read = new MobileBudget({userAgent:'iPhone',hardwareConcurrency:6,maxTouchPoints:5});
  read.setEmbedMode('read');
  const run = (hz, seconds) => {
    let last = 0;
    for (let i=1; i<=hz*seconds; i++) {
      const now = i*1000/hz;
      if (!read.due(now)) continue;
      read.observe((now-last)/1000, measured && i%8===0 ? 5 : null, 3);
      last = now;
    }
  };
  run(60,6);
  assert.equal(read.fps,60);
  read.reset();
  run(30,3);
  assert.equal(read.fps,45);
  read.reset();
  run(30,3);
  assert.equal(read.fps,30);
  read.reset();
  run(60,6);
  assert.equal(read.fps,30,'avoid immediately retrying a failed promotion');
}
console.log('30 / 45 / 60 fps scheduling passed');
globalThis.window=new EventTarget();
globalThis.screen={orientation:new EventTarget()};
globalThis.document={hidden:false};
window.DeviceOrientationEvent={};
const tilt=new Tilt();
await tilt.enable();
assert.equal(tilt.status,'waiting');
const move=(gamma)=>window.dispatchEvent(Object.assign(new Event('deviceorientation'),{beta:45,gamma,alpha:0}));
move(0);move(20);
assert.equal(tilt.status,'tracking');
assert.ok(tilt.update(performance.now(),.2).yaw>0);
tilt.disable();
let prompts=0;
window.DeviceOrientationEvent.requestPermission=async()=>{prompts++; return 'denied'};
await tilt.enable();
assert.equal(prompts,0);
assert.equal(tilt.status,'permission');
await tilt.enable(true);
assert.equal(tilt.status,'denied');
move(20);
assert.equal(tilt.status,'denied');
window.DeviceOrientationEvent.requestPermission=async()=>'granted';
await tilt.enable(true);
move(5);
assert.equal(tilt.status,'tracking');
tilt.disable();
console.log('Default motion, gesture gate, denial, grant and removal passed');

const {GlassDrops}=await load('src/postprocessing/GlassDrops.ts');
const panel={id:'hero',x:8,y:10,width:370,height:710,radius:18};
const layout={width:390,height:844,panels:[panel]};
for(const fps of [30,45,60]) {
  let seed=11;
  const sim=new GlassDrops(()=> (seed=(seed*16807)%2147483647)/2147483647);
  sim.step(1,0,layout,80);
  assert.equal(sim.drops.length,0);
  sim.step(10,1,layout,80);
  assert.ok(sim.drops.length<=4);
  for(let i=0;i<5*fps;i++) {
    sim.step(1/fps,1,layout,80);
    assert.ok(sim.drops.length<=80);
  }
  assert.ok(sim.drops.some(d=>d.speed>0));
  assert.ok(sim.drops.some(d=>d.tail));
  const before=sim.drops.length;
  sim.step(1/fps,0,layout,80);
  assert.ok(sim.drops.length>0 && sim.drops.length<=before);
  for(let i=0;i<7*fps;i++) sim.step(1/fps,0,layout,80);
  assert.equal(sim.drops.length,0);
}
const merge=new GlassDrops(()=>.5);
merge.step(.1,1,layout,80);
assert.equal(merge.drops.length,1,'coincident beads merge');
const bead=merge.drops[0];
assert.ok(bead.mass>16);
merge.step(1/60,0,{...layout,panels:[{...panel,y:-30}]},80);
assert.equal(bead.panel.y,-30);
merge.step(1/60,0,{...layout,panels:[]},80);
assert.equal(merge.drops.length,0);
console.log('Glass drops: merge, slide, trails, dry-out, panel movement, frame and spawn budgets passed');

// Embedded timing still feeds the adaptive budget once per completed sample.
const {PerformanceMonitor} = await load('src/core/PerformanceMonitor.ts');
let queries = 0;
const monitor = new PerformanceMonitor({
  getExtension: name => name === 'EXT_disjoint_timer_query_webgl2' ? {} : null,
  getParameter: () => false,
  createQuery: () => ({}), deleteQuery() {}, beginQuery() { queries++; }, endQuery() {},
  QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2,
  getQueryParameter: (_, key) => key === 1 ? true : 3000000,
});
function frame(frameId, timing) {
  monitor.beginFrame(frameId * 33, {frameId}, timing);
  monitor.beginGpuPass('otherPasses');
  monitor.beginGpuPass('skyPass');
  monitor.endGpuPass('skyPass');
  monitor.endGpuPass('otherPasses');
  monitor.endFrame(1);
}
for (let i=1; i<=16; i++) {
  frame(i, 'sample');
  assert.equal(monitor.lastGpuFrameTimeMs, i===9 ? 3 : null);
}
assert.equal(queries, 2);
monitor.resetContext();
frame(17, 'off');
assert.equal(monitor.lastGpuFrameTimeMs, null);
assert.equal(queries, 2);
frame(18, 'passes');
assert.equal(queries, 5);
monitor.dispose();
console.log('Sampled, disabled and full GPU timers passed');
