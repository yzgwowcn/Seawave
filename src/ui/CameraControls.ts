import * as THREE from 'three';
import type { OceanBackground } from '../OceanBackground';
import { CoastCameraPresetId, getBeachMeshHeightCPU } from '../ocean/CoastLayout';

const axes = [
  ['左右', -14,14,.1,'m'], ['前后位置',-4,24,.1,'m'], ['离地高度',.35,14,.05,'m'],
  ['水平转向',-74,74,.5,'°'], ['俯仰',-67,55,.5,'°'], ['视野',18,85,.5,'°'],
] as const;

// Clearance follows the beach instead of letting the camera tunnel below it.
function floor(x:number,z:number){
  return Math.max(0,getBeachMeshHeightCPU(x,z));
}

export class CameraControls {
  private abort = new AbortController();
  constructor(root:HTMLElement, actions:HTMLElement, ocean:OceanBackground){
    const camera=ocean.experience.camera;
    const locked=()=>ocean.experience.benchmark.isRunning || !camera.isInteractive;
    const panel=document.createElement('section');
    panel.className='sw-lens';
    panel.hidden=true;
    panel.setAttribute('aria-label','调节镜头');
    const drag=document.createElement('div');
    drag.className='sw-pan';
    drag.hidden=true;
    root.prepend(drag,panel);
    function button(parent:HTMLElement,name:string,click:()=>void){
      const b=document.createElement('button');
      b.className='sw-icon-btn';
      b.type='button';
      b.textContent=name;
      b.onclick=()=>{if(!locked())click()};
      parent.append(b);
      return b;
    }
    const cameraBar=document.createElement('div');
    cameraBar.className='sw-lens-actions';
    const views=document.createElement('div');
    views.className='sw-lens-views';
    actions.prepend(cameraBar);
    const heading=document.createElement('header');
    heading.textContent='镜头调节';
    panel.append(heading,views);
    let saved=camera.captureSnapshot();
    const go=(preset:CoastCameraPresetId|null)=>{
      camera.setFixedPreset(preset);
      sync();
    };
    const beach=button(cameraBar,'海滩',()=>go(camera.captureSnapshot().fixedPreset==='C7'?'C10':'C7'));
    const edit=button(cameraBar,'镜头',()=>toggle(panel.hidden));
    const sky=button(cameraBar,'观云',()=>{
      if(camera.captureSnapshot().fixedPreset==='C6'){
        if(saved.fixedPreset==='C6')go('C10');
        else {camera.restoreSnapshot(saved);sync();}
      }else{
        saved=camera.captureSnapshot();
        go('C6');
      }
    });
    function toggle(on:boolean){
      panel.hidden=drag.hidden=!on;
      edit.setAttribute('aria-expanded',String(on));
      edit.classList.toggle('is-active',on);
      if(on)sync();
    }
    button(heading,'收起',()=>toggle(false));
    const presets=[['沙径','C7'],['草丛','C8'],['灌木','C11'],['高处','C9'],['观海','C0'],['复位','C10']] as const;
    const choices=presets.map(([name,id])=>button(views,name,()=>go(id)));
    const controls=axes.map(([name,min,max,step,unit])=>{
      const row=document.createElement('label');
      const input=document.createElement('input');
      const out=document.createElement('output');
      input.type='range';
      input.min=String(min);input.max=String(max);input.step=String(step);
      input.setAttribute('aria-label',name);
      row.append(name,input,out);
      panel.append(row);
      input.oninput=()=>{apply()};
      return {input,out,unit};
    });
    const help=document.createElement('p');
    help.textContent='拖动画面转向 · 滚轮变焦 · 方向键移动 · Q / E 升降';
    panel.append(help);
    function values(){ return controls.map(c=>c.input.valueAsNumber); }
    function set(v:number[]){
      controls.forEach(({input,out,unit},i)=>{
        input.valueAsNumber=v[i];
        out.value=input.value+unit;
      });
    }
    function sync(){
      const {position:p,fov,quaternion,fixedPreset}=camera.captureSnapshot();
      const e=new THREE.Euler().setFromQuaternion(new THREE.Quaternion(...quaternion),'YXZ');
      set([p[0],p[2],p[1]-floor(p[0],p[2]),-THREE.MathUtils.radToDeg(e.y),THREE.MathUtils.radToDeg(e.x),fov]);
      beach.textContent=fixedPreset==='C7'?'岬角':'海滩';
      sky.textContent=fixedPreset==='C6'?'回到海面':'观云';
      choices.forEach((b,i)=>b.classList.toggle('is-active',fixedPreset===presets[i][1]));
    }
    function apply(){
      if(locked())return;
      const [x,z,h,az,el,fov]=values();
      const y=h+floor(x,z), a=THREE.MathUtils.degToRad(az), b=THREE.MathUtils.degToRad(el);
      camera.setCustomPose([x,y,z],[x+Math.sin(a),y+Math.tan(b),z-Math.cos(a)],fov);
      sync();
    }
    let startX=0,startY=0,initial:number[]=[];
    drag.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0||locked())return;
      drag.setPointerCapture(e.pointerId);
      initial=values();startX=e.clientX;startY=e.clientY;
    };
    drag.onpointermove=e=>{
      if(!drag.hasPointerCapture(e.pointerId)||locked())return;
      const v=initial.slice();
      const sensitivity=v[5]/Math.max(240,drag.clientHeight);
      v[3]-=(e.clientX-startX)*sensitivity;
      v[4]+=(e.clientY-startY)*sensitivity;
      set(v);apply();
    };
    drag.onwheel=e=>{
      if(locked()||e.ctrlKey)return;
      e.preventDefault();
      const v=values();v[5]+=2*Math.sign(e.deltaY);set(v);apply();
    };
    window.addEventListener('keydown',e=>{
      if(locked()||e.altKey||e.ctrlKey||e.metaKey||root.classList.contains('sw-ui-hidden'))return;
      if(e.key==='Escape'){toggle(false);return;}
      if(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)return;
      if(e.key.toLowerCase()==='c'&&!e.repeat){toggle(panel.hidden);return;}
      if(panel.hidden)return;
      const v=values(),key=e.key.toLowerCase(),step=e.shiftKey ? .8 : .2;
      const side=Number(key==='arrowright')-Number(key==='arrowleft');
      const forward=Number(key==='arrowup')-Number(key==='arrowdown');
      const rise=Number(key==='q')-Number(key==='e');
      if(!side&&!forward&&!rise)return;
      e.preventDefault();
      const a=THREE.MathUtils.degToRad(v[3]);
      v[0]+=step*(side*Math.cos(a)+forward*Math.sin(a));
      v[1]+=step*(side*Math.sin(a)-forward*Math.cos(a));
      v[2]+=step*rise;
      set(v);apply();
    },{signal:this.abort.signal});
    sync();
  }
  dispose(){ this.abort.abort(); }
}
