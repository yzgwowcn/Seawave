import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
const src=await readFile('src/environment/SolarClock.ts','utf8');
const {code}=await transform(src,{loader:'ts',format:'esm'});
const {solarAngles,horizonEvents,SolarClock,demoFrame,localDay}=
  await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const noon=Date.parse('2026-03-20T12:07:00Z');
assert.ok(solarAngles(noon,0,0).elevation>89.5);
assert.ok(solarAngles(noon+43200000,0,0).elevation< -89);
assert.ok(Math.abs(solarAngles(Date.parse('2026-06-21T12:00Z'),51.48,0).elevation-61.96)<.2);
const frame={...demoFrame,instantMs:Date.parse('2026-03-21T23:59:00+08:00')};
const {rise,set}=horizonEvents(frame);
assert.ok(rise<set);
for(const event of [rise,set]) assert.ok(Math.abs(solarAngles(event,frame.latitude,frame.longitude).elevation)<.001);
assert.equal(horizonEvents({...frame,latitude:89,instantMs:Date.parse('2026-06-21')}).set,undefined);
const clock=new SolarClock();
const preset={sunElevation:23,sunAzimuth:21,windSpeed:8,rainIntensity:.8};
clock.set({...frame,conditions:{rainIntensity:0,windSpeed:NaN},speed:360});
const s=clock.resolve(preset,1);
assert.equal(s.rainIntensity,0);
assert.equal(s.windSpeed,8);
assert.equal(localDay(clock.frame.instantMs)-localDay(frame.instantMs),86400000);
assert.equal(preset.sunElevation,23);
assert.equal(preset.rainIntensity,.8);
assert.throws(()=>clock.set({...frame,latitude:95}),RangeError);
for(let lat of [-89,0,18.23,23.438,89]){
  const day=Date.parse('2026-06-21');
  let prev;
  for(let minute=0;minute<=1440;minute++){
    const {elevation:e,azimuth:a}=solarAngles(day+60000*minute,lat,109.64);
    const r=Math.PI/180;
    const v=[Math.cos(e*r)*Math.sin(a*r),Math.sin(e*r),-Math.cos(e*r)*Math.cos(a*r)];
    assert.ok(Math.abs(Math.hypot(...v)-1)<1e-8);
    if(prev) assert.ok(Math.hypot(...v.map((x,i)=>x-prev[i]))<.0045);
    prev=v;
  }
}
clock.set(null);
assert.equal(clock.resolve(preset,0),preset);
console.log('Solar ephemeris, 5 latitude sweeps, polar dates, midnight, overrides and restore OK');
