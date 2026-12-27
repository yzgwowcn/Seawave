import type { OceanBackground } from '../OceanBackground';
import { demoFrame, horizonEvents, localDay, solarAngles } from '../environment/SolarClock';

const pad = (n:number) => String(n).padStart(2,'0');
const hhmm = (m:number) => pad(Math.floor(m/60))+':'+pad(m%60);
const dateText = (ms:number) => new Date(ms+28800000).toISOString().slice(0,10);

export function timeFromUrl(params:URLSearchParams) {
  const value=params.get('hour');
  if(!value || !Number.isFinite(+value) || +value<0 || +value>=24) return null;
  const ms=Date.parse(params.get('date')+'T00:00:00+08:00');
  return {...demoFrame,instantMs:(Number.isFinite(ms)?ms:localDay(demoFrame.instantMs)) + +value*3600000};
}

export class SolarControls {
  private timer: number;
  constructor(root:HTMLElement, actions:HTMLElement, ocean:OceanBackground) {
    const button=document.createElement('button');
    button.type='button';
    button.className='sw-icon-btn sw-time-button';
    button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-controls','solar-panel');
    actions.prepend(button);
    const panel=document.createElement('section');
    panel.id='solar-panel';
    panel.hidden=true;
    panel.className='sw-lens sw-solar';
    panel.setAttribute('aria-label','昼夜调节');
    panel.innerHTML=`
      <header>昼夜调节<button class="sw-icon-btn" data-close>收起</button></header>
      <div class="sw-clock"><strong></strong><span></span></div>
      <input type="range" min="0" max="1439" aria-label="当地时间" class="sw-hours">
      <div class="sw-ticks"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>
      <div class="sw-events">
        <button data-event="rise">日出</button><button data-event="noon">正午</button>
        <button data-event="set">日落</button><button data-event="night">夜间</button>
      </div>
      <div class="sw-play"><button data-play>播放</button>
        <select aria-label="时间倍率"><option value="1">实时倍率</option><option value="60">60 倍</option>
        <option value="360" selected>360 倍</option><option value="1440">1440 倍</option></select>
        <button data-reset>预设光照</button>
      </div>
      <details><summary>日期与机位方位 · UTC+8</summary>
        <label>日期<input type="date" min="1900-01-01" max="2100-12-31"></label>
        <label>纬度 °<input type="number" min="-90" max="90" step="any" data-field="latitude"></label>
        <label>经度 °<input type="number" min="-180" max="180" step="any" data-field="longitude"></label>
        <label>海岸朝向 °<input type="number" min="0" max="360" step="any" data-field="heading"></label>
        <p>默认亚龙湾附近坐标，虚拟海岸。朝向为场景正前方相对正北的顺时针角度。</p>
      </details>
      <p>拖动时间暂停播放。切换天气保留时刻，日落预设在此模式下仅改变天气与色调。</p>`;
    root.append(panel);
    const get=(q:string)=>panel.querySelector<HTMLElement>(q)!;
    const input=(q:string)=>panel.querySelector<HTMLInputElement>(q)!;
    const clock=ocean.experience.solar;
    const slider=input('.sw-hours'), date=input('[type=date]');
    const speed=panel.querySelector('select')!;
    const playing=()=>!!clock.frame?.speed;
    let draft={...demoFrame};
    let key='';
    let events:ReturnType<typeof horizonEvents>={};
    const fields=['latitude','longitude','heading'] as const;
    const sync=()=>{
      if(!clock.frame && !panel.hidden) {
        panel.hidden=true;
        button.classList.remove('is-active');
        button.setAttribute('aria-expanded','false');
      }
      if(clock.frame) draft={...clock.frame};
      const ms=draft.instantMs, m=Math.floor((ms-localDay(ms))/60000);
      const label=hhmm(m);
      const caption=clock.frame?'昼夜 · '+label:'昼夜';
      if(button.textContent!==caption) button.textContent=caption;
      if(panel.hidden) return;
      const id=[dateText(ms),draft.latitude,draft.longitude].join('/');
      if(id!==key){
        key=id;
        events=horizonEvents(draft);
        for(const name of ['rise','set'] as const){
          const btn=get('[data-event='+name+']') as HTMLButtonElement;
          btn.disabled=events[name]===undefined;
          btn.title=btn.disabled?'当日无此事件':hhmm(Math.floor((events[name]!-localDay(ms))/60000));
        }
      }
      const sun=solarAngles(ms,draft.latitude,draft.longitude);
      get('strong').textContent=label;
      get('.sw-clock span').textContent='太阳高度 '+sun.elevation.toFixed(1)+'°';
      get('[data-play]').textContent=playing()?'暂停':'播放';
      slider.value=String(m);
      slider.setAttribute('aria-valuetext',label);
      if(document.activeElement!==date) date.value=dateText(ms);
      for(const name of fields) {
        const el=input('[data-field='+name+']');
        if(document.activeElement!==el) el.value=String(draft[name]);
      }
    };
    const change=(instantMs=draft.instantMs, rate=0)=>{
      if(ocean.experience.benchmark.isRunning) return;
      ocean.setSceneFrame({...draft,instantMs,speed:rate});
      sync();
    };
    const toggle=(show:boolean)=>{
      if(show && ocean.experience.benchmark.isRunning) return;
      panel.hidden=!show;
      button.setAttribute('aria-expanded',String(show));
      button.classList.toggle('is-active',show);
      if(show && !clock.frame) change();
      sync();
    };
    button.onclick=()=>toggle(panel.hidden);
    panel.onkeydown=ev=>{
      if(ev.key==='Escape'){toggle(false);button.focus();}
      if(ev.target instanceof HTMLSelectElement) ev.stopPropagation();
    };
    get('[data-close]').onclick=()=>toggle(false);
    slider.oninput=()=>change(localDay(draft.instantMs)+Number(slider.value)*60000);
    date.onchange=()=>{
      if(date.value && date.validity.valid) change(Date.parse(date.value+'T00:00:00+08:00')+draft.instantMs-localDay(draft.instantMs));
    };
    for(const name of fields){
      const el=input('[data-field='+name+']');
      el.onchange=()=>{
        if(el.validity.valid && el.value!==''){draft[name]=el.valueAsNumber;change();}
        else el.value=String(draft[name]);
      };
    }
    for(const name of ['rise','noon','set','night'] as const){
      get('[data-event='+name+']').onclick=()=>{
        const start=localDay(draft.instantMs);
        const noon=(events.rise!=null && events.set!=null && events.rise<events.set)
          ? (events.rise+events.set)/2 : start+43200000;
        change(name==='rise'?events.rise!+360000:name==='set'?events.set!-600000:name==='night'?start+75600000:noon);
      };
    }
    get('[data-play]').onclick=()=>change(clock.frame?.instantMs,playing()?0:+speed.value);
    speed.onchange=()=>{if(playing()) change(clock.frame?.instantMs,+speed.value);};
    get('[data-reset]').onclick=()=>{ocean.setSceneFrame(null);toggle(false);};
    sync();
    this.timer=window.setInterval(sync,150);
  }
  dispose(){ window.clearInterval(this.timer); }
}
