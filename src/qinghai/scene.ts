import { solarAngles, type SceneFrame } from '../environment/SolarClock';
import type { WeatherPresetName } from '../environment/EnvironmentState';

type Fields = Record<string, unknown>;
interface ResponseData {
  utc_offset_seconds?: number;
  current?: Fields;
  current_units?: Fields;
  hourly?: Fields;
  hourly_units?: Fields;
  latitude?: number;
  longitude?: number;
  error?: unknown;
}
export interface Selection {
  dest: { lat: number; lon: number; marine: boolean };
  bundle: {
    forecast?: ResponseData;
    deterministic?: Record<string, ResponseData>;
    marine?: ResponseData;
  };
  /** Absolute UTC milliseconds. Leave unset for the device clock. */
  instantMs?: number;
  source?: 'ec' | 'forecast';
  /** Supply for offset-less local ISO series if the response omits it. */
  offsetSeconds?: number;
}
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const hour = 3600000;
const clamp = (v:number, min:number, max:number) => Math.min(max, Math.max(min,v));

function timestamp(v:unknown, offset?:number) {
  if (typeof v === 'number') return v * 1000; // Open-Meteo unix seconds
  if (typeof v !== 'string') return NaN;
  if (/(Z|[+-]\d\d:\d\d)$/.test(v)) return Date.parse(v);
  return offset == null ? NaN : Date.parse(v+'Z') - offset * 1000;
}

function sample(data:ResponseData | undefined, ms:number, offset?:number) {
  const series = data?.hourly;
  const times = !data?.error && Array.isArray(series?.time)
    ? series.time.map(t=>timestamp(t,number(data?.utc_offset_seconds) ?? offset)) : [];
  const idx = times.findIndex(t=>t >= ms);
  return (key:string, accumulated=false) => {
    const values = series?.[key];
    if (!Array.isArray(values) || !times.length) return;
    const next = idx < 0 ? undefined : number(values[idx]);
    if (accumulated) return idx >= 0 && times[idx]-ms < hour ? next : undefined;
    if (idx >= 0 && times[idx] === ms) return next;
    const j = idx < 0 ? times.length-1 : idx-1;
    const prev = number(values[j]);
    if (prev != null && next != null && times[idx]-times[j] <= hour*1.01) {
      return prev + (next-prev)*(ms-times[j])/(times[idx]-times[j]);
    }
    if (prev != null && ms-times[j] <= hour/2) return prev;
    if (idx >= 0 && times[idx]-ms <= hour/2) return next;
  };
}

function metresPerSecond(value:number, unit:unknown) {
  if (unit==='m/s') return value;
  if (unit==='kn') return value * .514444;
  if (unit==='mp/h' || unit==='mph') return value * .44704;
  return value / 3.6;
}

/** Solar bearing is geographic. The C10 camera looks 27.5° clockwise from -Z. */
export function coastHeading(ms:number, lat:number, lon:number, aspect:number) {
  const sun = solarAngles(ms,lat,lon);
  const rising = solarAngles(ms+60000,lat,lon).elevation > sun.elevation;
  // 40% / 60% across the frame. Fade the composition bias away from the horizon.
  const bias = Math.atan(.2 * Math.tan(61*Math.PI/360) * Math.min(aspect,1)) * 180/Math.PI;
  const relative = (rising ? -bias : bias) * clamp(1-Math.abs(sun.elevation)/25,0,1);
  const target = sun.azimuth - 27.5 - relative;
  const weight = clamp((35-Math.abs(sun.elevation))/20,0,1);
  const delta = ((target-249+540)%360)-180;
  return 249 + delta * weight * weight * (3-2*weight);
}

export function resolveScene(input:Selection, aspect:number, now=Date.now()) {
  const {dest:{lat,lon}, bundle, offsetSeconds} = input;
  if (!input.dest.marine || !Number.isFinite(lat) || !Number.isFinite(lon) ||
      Math.abs(lat)>90 || Math.abs(lon)>180) return null;
  const locked = number(input.instantMs);
  const manual = locked != null && Math.abs(locked) <= 8.64e15;
  const ms = manual ? locked : now;
  const f=bundle.forecast, ec=bundle.deterministic?.['ECMWF IFS'];
  const current = !manual && !f?.error && f?.current &&
    Math.abs(ms-timestamp(f.current.time,number(f.utc_offset_seconds) ?? offsetSeconds)) <= hour/2
    ? f.current : undefined;
  const order = input.source==='forecast' ? [f,ec] : [ec,f];
  const series = order.map(d=>({get:sample(d,ms,offsetSeconds),units:d?.hourly_units}));
  const read = (key:string, accumulated=false) => {
    const convert = (v:number,units?:Fields) => key==='wind_speed_10m'
      ? metresPerSecond(v,units?.[key]) : v;
    const value=number(current?.[key]);
    if (value != null) {
      if (key==='precipitation') {
        const interval=number(current?.interval);
        if (interval && interval>0) return value*3600/interval;
      } else return convert(value,f?.current_units);
    }
    for (const s of series) {
      const n=s.get(key,accumulated);
      if(n != null) return convert(n,s.units);
    }
  };
  const cloud=read('cloud_cover'), code=read('weather_code',true);
  const rain=read('precipitation',true), wind=read('wind_speed_10m');
  const visibility=read('visibility');
  if (cloud==null && rain==null && code==null) return null;
  if (code!=null && ((code>=71 && code<=77) || code===85 || code===86)) return null;
  const wet=code!=null && code>=51 && code<=99;
  const storm=(code??0)>=95 || (rain??0)>=10;
  const preset:WeatherPresetName = storm ? 'storm' : (rain??0)>0 || wet ? 'rainy'
    : (cloud??0)>=75 || code===3 || code===45 || code===48 ? 'overcast'
    : (wind??0)>=10 ? 'windy' : 'sunny';
  const conditions: NonNullable<SceneFrame['conditions']> = {};
  if (cloud!=null) {
    const cover=clamp(cloud/100,0,1);
    const low=clamp((read('cloud_cover_low') ?? cloud)/100,0,1);
    conditions.cloudCoverage=cover;
    conditions.cloudDensity=.42+.55*cover+.36*low;
  }
  if (rain!=null) conditions.rainIntensity=clamp(Math.sqrt(Math.max(0,rain)/10),0,1);
  if (wind!=null) conditions.windSpeed=clamp(wind,.5,30);
  if (visibility!=null) conditions.visibility=clamp(visibility,220,100000);
  const sea=bundle.marine;
  const dy=number(sea?.latitude), dx=number(sea?.longitude);
  if (dy!=null && dx!=null && 111.2*Math.hypot(lat-dy,(lon-dx)*Math.cos(lat*Math.PI/180))<=20) {
    const wave=sample(sea,ms,offsetSeconds)('wave_height');
    if(wave!=null && wave>=0) conditions.waveHeight=clamp(.33+.5*wave,.2,2.8);
  }
  const frame:SceneFrame={instantMs:ms, latitude:lat, longitude:lon,
    heading:coastHeading(ms,lat,lon,aspect), conditions, speed:0};
  return {frame,preset,manual, current:!!current};
}
