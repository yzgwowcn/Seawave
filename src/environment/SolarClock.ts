import type { EnvironmentState } from './EnvironmentState';

const radians = Math.PI / 180;
const day = 86400000;
const wrap = (x: number, n: number) => ((x % n) + n) % n;
export interface SceneFrame {
  instantMs: number;
  latitude: number;
  longitude: number;
  /** Bearing of the -Z axis clockwise from geographic north. */
  heading: number;
  speed?: number;
  conditions?: Partial<Pick<EnvironmentState,
    'cloudCoverage' | 'cloudDensity' | 'rainIntensity' | 'windSpeed' |
    'visibility' | 'fogDensity' | 'skyTurbidity' | 'waveHeight'>>;
}

export const demoFrame: SceneFrame = {
  instantMs: Date.parse('2026-03-21T17:30:00+08:00'),
  latitude: 18.23, longitude: 109.64, heading: 249
};

// Low-order solar ephemeris, geometric centre without refraction.
// Work in the local east/north/up basis to avoid angle lerp at solar noon.
export function solarAngles(ms: number, lat: number, lon: number) {
  const d = ms / day - 10957.5; // days since J2000 noon
  const mean = radians * wrap(357.529 + .98560028*d, 360);
  const lambda = radians * (wrap(280.459 + .98564736*d, 360)
    + 1.915*Math.sin(mean) + .020*Math.sin(2*mean));
  const eps = radians * (23.439 - .00000036*d);
  const ra = Math.atan2(Math.cos(eps)*Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps)*Math.sin(lambda));
  const h = radians * wrap(280.46061837 + 360.98564736629*d + lon, 360) - ra;
  const phi = radians * lat;
  const east = -Math.cos(dec)*Math.sin(h);
  const north = Math.sin(dec)*Math.cos(phi) - Math.cos(dec)*Math.cos(h)*Math.sin(phi);
  const up = Math.sin(dec)*Math.sin(phi) + Math.cos(dec)*Math.cos(h)*Math.cos(phi);
  return {
    elevation: Math.atan2(up, Math.hypot(east,north))/radians,
    azimuth: wrap(Math.atan2(east,north)/radians,360)
  };
}

// Demo dates use UTC+8 regardless of the browser's locale.
export function localDay(ms: number) {
  return Math.floor((ms + day/3)/day)*day - day/3;
}

export function horizonEvents(frame: SceneFrame) {
  const start = localDay(frame.instantMs);
  const height = (t:number) => solarAngles(t,frame.latitude,frame.longitude).elevation;
  const events: {rise?:number; set?:number} = {};
  let prev = height(start);
  for(let i=1; i<=96; i++) {
    let hi = start+i*day/96, lo = hi-day/96;
    const next = height(hi);
    if ((prev>=0) !== (next>=0)) {
      for(let j=0;j<18;j++) {
        const mid=(lo+hi)/2;
        if ((height(mid)>=0)===(prev>=0)) lo=mid;
        else hi=mid;
      }
      events[next>prev?'rise':'set']=hi;
    }
    prev=next;
  }
  return events;
}

const ranges = {
  cloudCoverage:[0,1], cloudDensity:[0,1.6], rainIntensity:[0,1], windSpeed:[.5,30],
  visibility:[220,100000], fogDensity:[0,1.4], skyTurbidity:[1,12], waveHeight:[.2,2.8]
} as const;

export class SolarClock {
  private input: SceneFrame | null = null;
  private readonly resolved = {} as EnvironmentState;
  get frame(): Readonly<SceneFrame> | null { return this.input; }

  set(frame: SceneFrame | null) {
    if (!frame) { this.input=null; return; }
    const {latitude,longitude,heading,instantMs,speed=0,conditions={}} = frame;
    if (![latitude,longitude,heading,instantMs,speed].every(Number.isFinite)
      || Math.abs(latitude)>90 || Math.abs(longitude)>180 || Math.abs(instantMs)>8.64e15
      || speed<0 || speed>3600) throw new RangeError('Invalid solar frame');
    const applied: SceneFrame['conditions'] = {};
    for(const key of Object.keys(ranges) as Array<keyof typeof ranges>) {
      const value=conditions[key];
      if(value == null || !Number.isFinite(value)) continue;
      const [min,max]=ranges[key];
      applied[key]=Math.min(max,Math.max(min,value));
    }
    this.input={latitude,longitude,heading,instantMs,speed,conditions:applied};
  }

  resolve(base: EnvironmentState, dt: number) {
    const f=this.input;
    if(!f) return base;
    f.instantMs += (f.speed ?? 0)*dt*1000;
    const sun=solarAngles(f.instantMs,f.latitude,f.longitude);
    // Never feed resolved lighting back into a preset transition.
    const s=Object.assign(this.resolved,base,f.conditions);
    s.sunElevation=sun.elevation;
    s.sunAzimuth=wrap(sun.azimuth-f.heading+180,360)-180;
    return s;
  }
}
