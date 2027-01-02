import { OceanBackground } from '../OceanBackground';
import { COAST_CAMERA_PRESETS } from '../ocean/CoastLayout';
import { computeSunDirection } from '../environment/EnvironmentState';
import { resolveScene, type Selection } from './scene';
import { Tilt } from './Tilt';

import type { GlassLayout } from '../postprocessing/GlassDrops';
export type { GlassLayout, GlassPanel } from '../postprocessing/GlassDrops';
export { resolveScene };
export type { Selection };

export interface QinghaiOptions {
  container: HTMLElement;
  selection: Selection;
  /** Called after the new image is ready, and on loss of the image. */
  onVisible?: (visible:boolean) => void;
  motion?: boolean;
  /** Called only on wet frames. Bounds relative to container in CSS pixels. */
  glassPanels?: () => GlassLayout;
}

/** The host keeps its original sky underneath the canvas and owns the weather UI. */
export function mountQinghai(options: QinghaiOptions) {
  const {container}=options;
  let selection=options.selection;
  const aspect=()=>container.clientWidth / Math.max(1,container.clientHeight);
  const first=resolveScene(selection,aspect());
  if (!first) return null;

  const ocean=new OceanBackground({container,weather:first.preset,interactive:false});
  const e=ocean.experience, canvas=e.renderer.canvas, budget=e.quality.budget;
  e.ocean.useBackgroundShader();
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tilt=new Tilt();
  const camera=e.camera.instance;
  const pose=COAST_CAMERA_PRESETS.C10;
  let scene=first;
  let disposed=false, immersive=false, visible=false, valid=true;
  let draws=0, animation=0, timer=0, lastMinute=-1, lastAspect=0, revision=0;
  const rad=Math.PI/180;
  if (options.glassPanels && !reduced) {
    const panels=options.glassPanels;
    e.postProcessing.setGlassPanels(()=>immersive ? null : panels());
  }
  canvas.setAttribute('aria-hidden','true');
  Object.assign(canvas.style,{position:'absolute',opacity:'0',transition:reduced?'none':'opacity .55s'});
  e.camera.setFixedPreset('C10');
  ocean.setLightningEnabled(false);
  if (e.quality.mobileAuto) {
    budget.setEmbedMode('read');
    if (options.motion ?? !reduced) void tilt.enable();
  }

  function show(on:boolean) {
    if (visible===on) return;
    visible=on;
    canvas.style.opacity=on?'1':'0';
    options.onVisible?.(on);
  }
  function hide() {
    cancelAnimationFrame(animation);
    animation=draws=0;
    show(false);
  }
  function sync(now:number, force=false) {
    const minute=Math.floor(now/60000);
    const ratio=camera.aspect;
    if (!force && (scene.manual || lastMinute===minute) && lastAspect===ratio) return;
    lastMinute=minute;
    lastAspect=ratio;
    const next=resolveScene(selection,ratio,now);
    if(!next) {
      valid=false;
      hide();
      ocean.pause();
      return;
    }
    scene=next;
    if(ocean.weather!==next.preset) ocean.setWeather(next.preset,{duration: force ? .8 : 4});
    ocean.setSceneFrame(next.frame);
  }
  sync(Date.now(),true);

  e.hostFrame=(now,dt)=>{
    sync(Date.now());
    if (options.glassPanels) e.postProcessing.setGlassQuality(e.quality.mobileAuto ?
      budget.level : e.quality.currentTier==='high' ? 4 : e.quality.currentTier==='medium' ? 3 : 1);
    const motion=tilt.update(now,dt);
    if (e.quality.mobileAuto && budget.setEmbedMode(immersive || motion.active ? 'active' : 'read')) {
      e.handleResize();
    }
    // From the original preset each frame, never integrate device rotation.
    const limit=Math.min(3,Math.atan(camera.aspect*.18)/rad);
    const yaw=Math.max(-limit,Math.min(limit,motion.yaw));
    camera.rotation.set((pose.pitchDeg!+motion.pitch)*rad,(pose.yawDeg!+yaw)*rad,0,'YXZ');
  };
  e.hostSubmitted=()=>{
    if(disposed || !valid || visible || document.hidden || animation ||
       !canvas.width || !canvas.height || e.renderer.gl.isContextLost()) return;
    if(++draws>=2) animation=requestAnimationFrame(()=>{
      animation=0;
      if(!disposed && valid && !document.hidden && !e.renderer.gl.isContextLost()) show(true);
    });
  };

  function visibility() {
    clearInterval(timer);
    tilt.recenter();
    if (document.hidden) {
      // The engine pauses RAF when hidden. Browsers may also suspend timers.
      timer=window.setInterval(()=>{
        if (!disposed && document.hidden && valid && visible && !e.renderer.gl.isContextLost()) {
          e.stepManualFrame(1/30);
        }
      },1000);
    } else if (valid) {
      sync(Date.now(),true);
      if(valid) ocean.resume();
    }
  }
  function lost() { ocean.pause(); hide(); }
  function restored() {
    if (valid) { sync(Date.now(),true); if(valid) ocean.resume(); }
  }
  canvas.addEventListener('webglcontextlost',lost);
  canvas.addEventListener('webglcontextrestored',restored);
  document.addEventListener('visibilitychange',visibility);
  if(document.hidden) {ocean.pause(); visibility();}

  return {
    update(next:Selection, sequence=revision+1) {
      if(disposed || sequence<revision) return false;
      revision=sequence;
      if (!visible || next.dest.lat!==selection.dest.lat || next.dest.lon!==selection.dest.lon) hide();
      selection=next;
      valid=true;
      sync(Date.now(),true);
      if (valid && !e.renderer.gl.isContextLost()) ocean.resume();
      return valid;
    },
    setImmersive(value:boolean) { immersive=value; },
    setMotion(value:boolean) { return value ? tilt.enable(true) : tilt.disable(); },
    recenter:tilt.recenter,
    status() {
      const s=ocean.state;
      const p=computeSunDirection(s.sunElevation,s.sunAzimuth)
        .applyQuaternion(camera.quaternion.clone().invert());
      const front=p.z<0;
      p.applyMatrix4(camera.projectionMatrix);
      return { visible, refining:e.ocean.refining, drops:e.postProcessing.dropCount, frames:e.renderFrameId, weather:ocean.weather, instantMs:scene.frame.instantMs,
        motion:tilt.status, fps:ocean.getPerformanceSnapshot().fps,
        target:document.hidden ? 1 : e.quality.mobileAuto ? budget.fps : null,
        level:e.quality.mobileAuto ? budget.mode.name : e.quality.currentTier,
        elevation:s.sunElevation, sun:front ? [(1+p.x)/2,(1-p.y)/2] : null,
        yaw:camera.rotation.y/rad, pitch:camera.rotation.x/rad };
    },
    destroy() {
      if (disposed) return;
      disposed=true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange',visibility);
      canvas.removeEventListener('webglcontextlost',lost);
      canvas.removeEventListener('webglcontextrestored',restored);
      tilt.disable();
      hide();
      ocean.destroy();
    }
  };
}
