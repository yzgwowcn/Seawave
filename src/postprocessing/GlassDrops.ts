// Adapted from SardineFish/raindrop-fx (bae4081), MIT, see licenses/raindrop-fx.txt.
// Coordinates are CSS pixels relative to the canvas, with +y down.
export interface GlassPanel {
  id: string;
  x: number; y: number; width: number; height: number; radius: number;
}
export interface GlassLayout {
  width: number; height: number; panels: GlassPanel[];
}
interface Drop {
  panel: GlassPanel;
  x:number; y:number; mass:number; speed:number; slip:number; drift:number;
  age:number; trail:number; tail:boolean;
}
export const MAX_DROPS = 384;
export class GlassDrops {
  readonly drops: Drop[] = [];
  private credit = 0;
  private readonly cells = new Map<number, number>();
  private readonly next = new Int16Array(MAX_DROPS);
  constructor(private readonly random = Math.random) {}

  clear() {
    this.drops.length = this.credit = 0;
    this.cells.clear();
  }

  private spawn(panel:GlassPanel, x:number, y:number, mass:number, tail=false) {
    this.drops.push({panel,x,y,mass,tail,speed:0,age:0,trail:0,
      slip:12 + 14*this.random(),drift:this.random()*.18-.09});
  }

  step(seconds:number, intensity:number, layout:GlassLayout, limit:number) {
    // Never catch up a suspended tab's accumulated spawn debt.
    const dt = Math.min(.1,Math.max(0,seconds));
    const rain = Math.min(1,Math.max(0,intensity));
    const {width,height,panels} = layout;
    const drops = this.drops;
    if (!panels.length || width<=0 || height<=0) { this.clear(); return; }
    const max = Math.min(MAX_DROPS,limit);
    if (drops.length>max) drops.length=max;
    let remaining = max<=110 ? 4 : 8;
    const area = (p:GlassPanel) => Math.max(0,Math.min(width,p.x+p.width)-Math.max(0,p.x)) *
      Math.max(0,Math.min(height,p.y+p.height)-Math.max(0,p.y));
    const total = panels.reduce((n,p)=>n+area(p),0);
    const rate = Math.min(max*.46, total/5200) * rain;
    this.credit = rain>0 ? Math.min(remaining,this.credit+dt*rate) : 0;
    while (this.credit>=1 && drops.length<max && total>0) {
      this.credit--;
      remaining--;
      let pick=this.random()*total;
      const p=panels.find(v=>(pick-=area(v))<0) ?? panels[0];
      const x=Math.max(0,-p.x), y=Math.max(0,-p.y);
      const radius=1.45 + Math.pow(this.random(),2.25)*(4.5+2.4*rain);
      this.spawn(p,x+this.random()*(Math.min(width-p.x,p.width)-x),
        y+this.random()*(Math.min(height-p.y,p.height)-y),radius*radius);
    }

    for (let i=drops.length-1; i>=0; i--) {
      const d=drops[i];
      const p=panels.find(v=>v.id===d.panel.id);
      // Radius erodes at a steady pace after rain stops. Tiny beads dry first.
      const r=Math.sqrt(d.mass)-dt*(rain>0 ? .46 : 1.9);
      if (!p || r<.55 || d.x<0 || d.x>p.width || d.y>p.height ||
          d.y+p.y < -16 || d.y+p.y>height+16 || d.x+p.x< -16 || d.x+p.x>width+16) {
        drops[i]=drops[drops.length-1]; drops.pop(); continue;
      }
      d.panel=p; d.mass=r*r; d.age+=dt;
      const g=260*Math.max(0,1-d.slip/d.mass);
      d.speed=(d.speed+g*dt)/(1+1.85*dt);
      const dy=d.speed*dt;
      d.y+=dy; d.x+=d.drift*dy; d.trail+=dy;
      if (rain && d.trail>2.7*r && d.speed>25 && remaining>0 && drops.length<max) {
        const mass=d.mass*.055;
        this.spawn(p,d.x,d.y-2.6*r,mass,true);
        remaining--; d.mass-=mass; d.trail=0;
      }
    }

    // 24px bins cover the largest pair of beads. Only collide on the same pane.
    this.cells.clear();
    for (let i=0;i<drops.length;i++) {
      const a=drops[i];
      const cell=Math.floor((a.x+a.panel.x)/24)+65536*Math.floor((a.y+a.panel.y)/24);
      for (let row=-1;row<=1 && a.mass;row++) for (let col=-1;col<=1 && a.mass;col++) {
        let j=this.cells.get(cell+col+65536*row) ?? -1;
        for (;j!==-1;j=this.next[j]) {
          const b=drops[j];
          if (b.panel!==a.panel || (a.tail && a.age<.18) || (b.tail && b.age<.18)) continue;
          const reach=.82*(Math.sqrt(a.mass)+Math.sqrt(b.mass));
          if ((a.x-b.x)**2+(a.y-b.y)**2>reach*reach) continue;
          const mass=a.mass+b.mass;
          const t=a.mass/mass;
          b.x+=(a.x-b.x)*t; b.y+=(a.y-b.y)*t; b.speed+=(a.speed-b.speed)*t;
          b.mass=Math.min(121,mass); b.age=Math.max(a.age,b.age);
          a.mass=0;
          break;
        }
      }
      if (a.mass) {
        this.next[i]=this.cells.get(cell) ?? -1;
        this.cells.set(cell,i);
      }
    }
    let count=0;
    for (const d of drops) if (d.mass>0) drops[count++]=d;
    drops.length=count;
  }
}
