import * as THREE from 'three';
import {
  COAST_CAMERA_PRESETS,
  CoastCameraPresetId,
} from '../ocean/CoastLayout';

export interface CameraMatrixMetadata {
  preset: CoastCameraPresetId | 'custom' | 'default';
  position: [number, number, number];
  quaternion: [number, number, number, number];
  fov: number;
  aspect: number;
  matrixWorld: number[];
  projectionMatrix: number[];
}

/**
 * First-person coastal观景 camera positioned ~2.15m above mean sea level.
 * Framed so the horizon sits around ~40% from top (40% sky / 60% ocean).
 * Features ultra-subtle breathing motion, damped mouse parallax, and
 * deterministic fixed camera presets (C0-C11) for reproducible A/B captures.
 */
export interface CameraSnapshot {
  fixedPreset: CoastCameraPresetId | 'custom' | null;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  fov: number;
  interactive: boolean;
}

export class Camera {
  public readonly instance: THREE.PerspectiveCamera;

  private readonly basePosition = new THREE.Vector3(0, 2.15, 10.0);
  private readonly basePitch = THREE.MathUtils.degToRad(-4.8);
  private readonly baseYaw = 0;

  private targetMouseX = 0;
  private targetMouseY = 0;
  private currentMouseX = 0;
  private currentMouseY = 0;
  private interactive = true;
  private benchmarkLocked = false;
  private fixedPreset: CoastCameraPresetId | 'custom' | null = null;

  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerLeaveBound: () => void;

  constructor(aspect: number, interactive = true) {
    this.interactive = interactive;
    this.instance = new THREE.PerspectiveCamera(50, aspect, 0.15, 5500);
    this.instance.position.copy(this.basePosition);
    this.euler.set(this.basePitch, this.baseYaw, 0, 'YXZ');
    this.instance.quaternion.setFromEuler(this.euler);

    this.onPointerMoveBound = (e: PointerEvent) => {
      if (!this.interactive || this.benchmarkLocked || this.fixedPreset !== null) {
        return;
      }
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      this.targetMouseX = THREE.MathUtils.clamp(nx, -1, 1);
      this.targetMouseY = THREE.MathUtils.clamp(ny, -1, 1);
    };

    this.onPointerLeaveBound = () => {
      this.targetMouseX = 0;
      this.targetMouseY = 0;
    };

    window.addEventListener('pointermove', this.onPointerMoveBound, {
      passive: true,
    });
    window.addEventListener('pointerleave', this.onPointerLeaveBound, {
      passive: true,
    });
  }

  public get isInteractive(): boolean {
    return this.interactive;
  }

  public setInteractive(enabled: boolean): void {
    this.interactive = enabled;
    if (!enabled) {
      this.targetMouseX = 0;
      this.targetMouseY = 0;
    }
  }

  public setBenchmarkLock(locked: boolean): void {
    this.benchmarkLocked = locked;
    if (locked) {
      this.targetMouseX = 0;
      this.targetMouseY = 0;
      this.currentMouseX = 0;
      this.currentMouseY = 0;
      this.fixedPreset = null;
      this.instance.fov = 50;
      this.instance.updateProjectionMatrix();
      this.instance.position.copy(this.basePosition);
      this.euler.set(this.basePitch, this.baseYaw, 0, 'YXZ');
      this.instance.quaternion.setFromEuler(this.euler);
      this.instance.updateMatrixWorld();
    }
  }

  /**
   * Locks camera cleanly to a named deterministic capture preset (C0-C11),
   * or pass null to return to normal coastal camera breathing & parallax.
   */
  public setFixedPreset(presetId: CoastCameraPresetId | null): void {
    this.fixedPreset = presetId;
    if (!presetId) {
      this.instance.fov = 50;
      this.instance.updateProjectionMatrix();
      return;
    }
    const p = COAST_CAMERA_PRESETS[presetId];
    if (!p) return;

    this.targetMouseX = 0;
    this.targetMouseY = 0;
    this.currentMouseX = 0;
    this.currentMouseY = 0;
    this.instance.fov = p.fov;
    this.instance.updateProjectionMatrix();
    this.instance.position.set(p.position[0], p.position[1], p.position[2]);
    if (p.target) {
      this.instance.lookAt(p.target[0], p.target[1], p.target[2]);
    } else {
      this.euler.set(
        THREE.MathUtils.degToRad(p.pitchDeg ?? -4.8),
        THREE.MathUtils.degToRad(p.yawDeg ?? 0),
        0,
        'YXZ'
      );
      this.instance.quaternion.setFromEuler(this.euler);
    }
    this.instance.updateMatrixWorld();
  }

  public setCustomPose(
    position: [number, number, number],
    target: [number, number, number],
    fov = 50
  ): void {
    this.fixedPreset = 'custom';
    this.instance.fov = fov;
    this.instance.updateProjectionMatrix();
    this.instance.position.set(position[0], position[1], position[2]);
    this.instance.lookAt(target[0], target[1], target[2]);
    this.instance.updateMatrixWorld();
  }

  public captureSnapshot(): CameraSnapshot {
    this.instance.updateMatrixWorld();
    return {
      fixedPreset: this.fixedPreset,
      position: [
        this.instance.position.x,
        this.instance.position.y,
        this.instance.position.z,
      ],
      quaternion: [
        this.instance.quaternion.x,
        this.instance.quaternion.y,
        this.instance.quaternion.z,
        this.instance.quaternion.w,
      ],
      fov: this.instance.fov,
      interactive: this.interactive,
    };
  }

  public restoreSnapshot(snap: CameraSnapshot): void {
    this.benchmarkLocked = false;
    this.interactive = snap.interactive;
    this.targetMouseX = 0;
    this.targetMouseY = 0;
    this.currentMouseX = 0;
    this.currentMouseY = 0;
    this.fixedPreset = snap.fixedPreset;
    if (snap.fixedPreset && snap.fixedPreset !== 'custom') {
      this.setFixedPreset(snap.fixedPreset);
      if (Math.abs(this.instance.fov - snap.fov) > 0.001) {
        this.instance.fov = snap.fov;
        this.instance.updateProjectionMatrix();
      }
      return;
    }
    this.instance.fov = snap.fov;
    this.instance.updateProjectionMatrix();
    this.instance.position.set(
      snap.position[0],
      snap.position[1],
      snap.position[2]
    );
    this.instance.quaternion.set(
      snap.quaternion[0],
      snap.quaternion[1],
      snap.quaternion[2],
      snap.quaternion[3]
    );
    this.instance.updateMatrixWorld();
  }

  public getMatrixMetadata(): CameraMatrixMetadata {
    this.instance.updateMatrixWorld();
    return {
      preset: this.fixedPreset ?? 'default',
      position: [
        Number(this.instance.position.x.toFixed(4)),
        Number(this.instance.position.y.toFixed(4)),
        Number(this.instance.position.z.toFixed(4)),
      ],
      quaternion: [
        Number(this.instance.quaternion.x.toFixed(5)),
        Number(this.instance.quaternion.y.toFixed(5)),
        Number(this.instance.quaternion.z.toFixed(5)),
        Number(this.instance.quaternion.w.toFixed(5)),
      ],
      fov: this.instance.fov,
      aspect: Number(this.instance.aspect.toFixed(4)),
      matrixWorld: Array.from(this.instance.matrixWorld.elements).map((v) =>
        Number(v.toFixed(5))
      ),
      projectionMatrix: Array.from(this.instance.projectionMatrix.elements).map(
        (v) => Number(v.toFixed(5))
      ),
    };
  }

  public resize(width: number, height: number): void {
    this.instance.aspect = Math.max(0.1, width / Math.max(1, height));
    this.instance.updateProjectionMatrix();
  }

  public update(
    elapsed: number,
    delta: number,
    reducedMotion: boolean,
    windSpeed: number
  ): void {
    if (this.fixedPreset !== null) {
      this.instance.updateMatrixWorld();
      return;
    }

    if (this.benchmarkLocked) {
      this.instance.position.copy(this.basePosition);
      this.euler.set(this.basePitch, this.baseYaw, 0, 'YXZ');
      this.instance.quaternion.setFromEuler(this.euler);
      return;
    }

    const damp = 1 - Math.exp(-delta * 2.4);
    this.currentMouseX += (this.targetMouseX - this.currentMouseX) * damp;
    this.currentMouseY += (this.targetMouseY - this.currentMouseY) * damp;

    const motionAmp = reducedMotion ? 0.15 : 1.0;
    const windMicro = Math.min(1, windSpeed / 22) * 0.35;
    const breathY =
      (Math.sin(elapsed * 0.85) * 0.022 +
        Math.sin(elapsed * 0.37 + 1.1) * 0.012) *
      motionAmp;
    const breathPitch = Math.sin(elapsed * 0.85 - 0.5) * 0.0018 * motionAmp;
    const breathRoll =
      Math.sin(elapsed * 0.43 + 0.7) * (0.0012 + windMicro * 0.0015) * motionAmp;

    const parallaxScale = this.interactive ? motionAmp : 0;
    const posX = this.currentMouseX * 0.18 * parallaxScale;
    const posY = -this.currentMouseY * 0.06 * parallaxScale;

    this.instance.position.set(
      this.basePosition.x + posX,
      this.basePosition.y + posY + breathY,
      this.basePosition.z
    );

    const yaw = this.baseYaw - this.currentMouseX * 0.038 * parallaxScale;
    const pitch =
      this.basePitch - this.currentMouseY * 0.018 * parallaxScale + breathPitch;

    this.euler.set(pitch, yaw, breathRoll, 'YXZ');
    this.instance.quaternion.setFromEuler(this.euler);
  }

  public dispose(): void {
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerleave', this.onPointerLeaveBound);
  }
}
