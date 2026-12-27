import { Euler, Quaternion, Vector3, MathUtils } from 'three';

type OrientationApi = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};
export class Tilt {
  status: 'off'|'permission'|'waiting'|'tracking'|'unavailable'|'denied' = 'off';
  private subscribed = false;
  private zero: Quaternion | null = null;
  private last = 0;
  private liveUntil = 0;
  private waitingSince = 0;
  private yaw = 0;
  private pitch = 0;
  private goalYaw = 0;
  private goalPitch = 0;
  private generation = 0;
  private readonly euler = new Euler();
  private readonly q = new Quaternion();
  private readonly axis = new Vector3(0,0,1);
  private readonly rotation = new Quaternion();

  private readonly event = (e:DeviceOrientationEvent) => {
    if (document.hidden || e.beta==null || e.gamma==null ||
        ![e.beta,e.gamma,e.alpha??0].every(Number.isFinite)) return;
    const r=Math.PI/180;
    const angle = screen.orientation?.angle ?? window.orientation ?? 0;
    this.q.setFromEuler(this.euler.set(e.beta*r,e.gamma*r,(e.alpha??0)*r,'ZXY'));
    this.q.multiply(this.rotation.setFromAxisAngle(this.axis,-angle*r));
    if (!this.zero) this.zero = this.q.clone().invert();
    this.euler.setFromQuaternion(this.q.premultiply(this.zero),'YXZ');
    const tilt=(v:number,max:number)=>MathUtils.clamp(Math.sign(v)*Math.max(0,Math.abs(v/r)-.5)*.18,-max,max);
    const x=tilt(this.euler.y,3), y=tilt(this.euler.x,1.6);
    this.last=performance.now();
    if (Math.abs(x-this.goalYaw)+Math.abs(y-this.goalPitch)>.04) this.liveUntil=this.last+1200;
    this.goalYaw=x; this.goalPitch=y;
    this.status='tracking';
  };

  readonly recenter = () => {
    this.zero=null;
    this.pitch=this.yaw=this.goalPitch=this.goalYaw=this.liveUntil=0;
    this.waitingSince=performance.now();
  };

  async enable(gesture=false) {
    const api=window.DeviceOrientationEvent as OrientationApi | undefined;
    if (!api) { this.status='unavailable'; return; }
    if (this.subscribed && this.status !== 'permission') return;
    if (typeof api.requestPermission==='function') {
      if (!gesture) {
        // Some browsers already deliver samples after an earlier grant.
        this.status='permission';
        this.listen();
        return;
      }
      this.disable();
      return this.ask(api);
    }
    this.status='waiting';
    this.listen();
  }

  private async ask(api:OrientationApi) {
    const id = ++this.generation;
    if (api.requestPermission) {
      try {
        const granted=await api.requestPermission();
        if (id!==this.generation) return;
        if(granted!=='granted') { this.status='denied'; return; }
      } catch { if (id===this.generation) this.status='denied'; return; }
    }
    this.status='waiting';
    this.listen();
  }

  private listen() {
    this.recenter();
    this.subscribed=true;
    window.addEventListener('deviceorientation',this.event);
    window.addEventListener('orientationchange',this.recenter);
    screen.orientation?.addEventListener?.('change',this.recenter);
  }

  update(now:number,dt:number) {
    if (this.status==='waiting' && now-this.waitingSince>2500) {
      this.disable();
      this.status='unavailable';
    }
    const k=1-Math.exp(-dt/.21);
    if(now-this.last>1500) this.goalYaw=this.goalPitch=0;
    this.yaw+=(this.goalYaw-this.yaw)*k;
    this.pitch+=(this.goalPitch-this.pitch)*k;
    return {yaw:this.yaw,pitch:this.pitch,active:now<this.liveUntil};
  }

  disable() {
    this.generation++;
    this.subscribed=false;
    window.removeEventListener('deviceorientation',this.event);
    window.removeEventListener('orientationchange',this.recenter);
    screen.orientation?.removeEventListener?.('change',this.recenter);
    this.recenter();
    this.status='off';
  }
}
