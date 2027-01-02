// No device model inference. Start with coarse capability hints, then measure.
const modes = [
  {name:'节能', render: .98, output: 1.15, pixels: 340000, outPixels:440000, sharp:.18},
  {name:'均衡', render:1.22, output:1.60, pixels:530000, outPixels:850000, sharp:.26},
  {name:'清晰', render:1.55, output:2.00, pixels:820000, outPixels:1350000, sharp:.28},
  {name:'精细', render:1.82, output:2.25, pixels:1120000,outPixels:1680000, sharp:.24},
] as const;
type DeviceHints = Pick<Navigator, 'userAgent' | 'maxTouchPoints' | 'hardwareConcurrency'> & {deviceMemory?: number};
function query() {
  return new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
}
export function isMobileDevice(nav: DeviceHints | undefined = globalThis.navigator, params = query()) {
  const ua = nav?.userAgent || '';
  return params.get('mobile') === '1' || /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (/Macintosh/.test(ua) && (nav?.maxTouchPoints || 0) > 1);
}

export class MobileBudget {
  readonly background: boolean;
  readonly fixed: boolean;
  reductions = 0;
  private readonly intervals = new Float32Array(300);
  private samples = 0;

  // Only sort on demand when the mobile HUD is visible.
  get p95() {
    if (this.samples < 30) return null;
    const sorted = this.intervals.slice(0, Math.min(this.samples, this.intervals.length)).sort();
    return sorted[Math.ceil(sorted.length * .95) - 1];
  }
  readonly mobile:boolean;
  readonly maxLevel:number;
  readonly testMode:string;
  level:number;
  private next=0;
  private elapsed=0;
  private bad=0;
  private count=0;
  private spent=0;
  private timed=0;
  private stable=0;
  private hold=0;
  private slow=0;
  private warming=1;
  constructor(nav: DeviceHints | undefined = globalThis.navigator, params = query()) {
    this.mobile = isMobileDevice(nav, params);
    this.testMode = params.get('mobileTest') || '';
    this.fixed = this.mobile && /^[0-3]$/.test(this.testMode);
    this.background = this.mobile && !this.fixed && params.get('background') === '1';
    const ua = nav?.userAgent || '';
    const cores = nav?.hardwareConcurrency || 0;
    const memory = nav?.deviceMemory || 0;
    const small=(cores>0 && cores<=4 && !/iPhone|iPad|iPod/i.test(ua)) || (memory>0 && memory<=3);
    // CPU core counts can be privacy-capped. They only affect startup.
    this.maxLevel=memory>0 && memory<=3 ? 1 : this.background ? 2 : 3;
    this.level=small?0:1;
    if (this.fixed) this.level=+this.testMode;
  }

  private embedMode: 'read' | 'active' | null = null;
  private readFps: 30 | 45 | 60 = 30;
  private limited = false;
  setEmbedMode(mode: 'read' | 'active') {
    if (mode === this.embedMode) return false;
    this.embedMode = mode;
    this.reset();
    if (mode === 'read' && !this.fixed && this.level > 2) {
      this.level = 2;
      return true;
    }
    return false;
  }

  get mode(){return modes[this.level];}
  get fps() {
    if (this.embedMode === 'read') return this.readFps;
    if (this.embedMode === 'active') return this.limited ? 45 : 60;
    return this.background || this.slow >= 2 ? 20 : 30;
  }
  get name(){return this.mode.name+' · '+this.fps;}
  ratios(w:number,h:number,dpr:number){
    const area=Math.max(1,w*h),m=this.mode;
    const output=Math.min(dpr,m.output,Math.sqrt(m.outPixels/area));
    const render=Math.min(output,m.render,Math.sqrt(m.pixels/area));
    return {render,output:this.testMode==='raw'?render:output};
  }
  // Keep phase on 60, 90 and 120 Hz displays. Drop missed deadlines.
  due(now:number){
    if(now<this.next-1) return false;
    const step=1000/this.fps;
    // At 45 fps on a 60 Hz display intervals alternate between one and two ticks.
    const tolerance = this.fps >= 45 ? step : step*.65;
    this.next=(now-this.next>tolerance ? now : this.next)+step;
    return true;
  }
  reset(){
    this.samples=0;
    this.next=0;
    this.warming=1;
    this.elapsed=this.count=this.bad=this.spent=this.timed=this.stable=0;
  }
  observe(dt:number,gpu:number|null,cpu:number){
    if (dt <= 0) return false;
    if(this.warming>0){this.warming-=dt;return false;}
    this.intervals[this.samples++ % this.intervals.length] = dt * 1000;
    if (this.fixed) return false;
    this.elapsed+=dt;this.count++;
    const budget=1000/this.fps;
    const lateLimit = this.fps === 60 ? 25 : this.fps === 45 ? 36 : budget*1.23;
    if(dt*1000>lateLimit || cpu>budget*.68 || (gpu!=null && gpu>budget*.82))this.bad++;
    if(gpu!=null && gpu>0){this.spent+=gpu;this.timed++;}
    if(this.elapsed<1.45)return false;
    const late=this.bad/this.count;
    const cost=this.timed >= (this.embedMode ? 3 : 1) ? this.spent/this.timed : null;
    this.hold=Math.max(0,this.hold-this.elapsed);
    const overload=late>.12 || this.count/this.elapsed<this.fps*.88 || (cost!=null&&cost>budget*.72);
    if (!overload && this.slow === 1) this.slow = 0;
    const spare=late<.045 && (cost==null || cost<budget*.48);
    this.stable=spare?this.stable+this.elapsed:0;
    this.elapsed=this.count=this.bad=this.spent=this.timed=0;
    if(overload){
      this.stable=0;this.hold=22;
      if (this.embedMode === 'read' && this.readFps > 30) {
        this.readFps = this.readFps === 60 ? 45 : 30;
        this.reductions++;
        this.reset();
        return false;
      }
      if (this.embedMode === 'active' && !this.limited) {
        this.limited = true;
        this.reductions++;
        this.reset();
        return false;
      }
      if(this.level>0){this.reductions++;this.level--;return true;}
      if (!this.embedMode && !this.background && this.slow < 2 && ++this.slow === 2) this.reductions++;
    } else if (this.embedMode === 'read' && this.readFps < 60 && !this.hold &&
               this.stable >= 1.45 && this.level > 0) {
      // Try one step at a time on devices without GPU timing. A measured
      // frame below 8 ms can skip the uneven 45 Hz cadence on 60 Hz screens.
      this.readFps = this.readFps === 45 || (cost !== null && cost < 8) ? 60 : 45;
      this.reset();
      return false;
    }else if(this.stable>=(this.level>=2?9:4) && !this.hold){
      this.stable=0;
      if(this.slow){this.slow=0;return false;}
      if (this.embedMode === 'active' && this.limited) {
        this.limited = false;
        this.reset();
        return false;
      }
      const ceiling = this.embedMode === 'read' ? Math.min(2, this.maxLevel) : this.maxLevel;
      if(this.level<ceiling){this.level++;return true;}
    }
    return false;
  }
}
