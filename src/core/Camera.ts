import * as THREE from 'three';

/**
 * First-person coastal观景 camera positioned ~2.15m above mean sea level.
 * Framed so the horizon sits around ~40% from top (40% sky / 60% ocean).
 * Features ultra-subtle breathing motion and damped low-amplitude mouse parallax.
 */
export class Camera {
  public readonly instance: THREE.PerspectiveCamera;

  private readonly basePosition = new THREE.Vector3(0, 2.15, 10.0);
  // Looking slightly downward (-4.8 deg) places the infinite horizon at ~40% from top of frame
  private readonly basePitch = THREE.MathUtils.degToRad(-4.8);
  private readonly baseYaw = 0;

  private targetMouseX = 0;
  private targetMouseY = 0;
  private currentMouseX = 0;
  private currentMouseY = 0;
  private interactive = true;
  private benchmarkLocked = false;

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
      if (!this.interactive || this.benchmarkLocked) return;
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
      this.instance.position.copy(this.basePosition);
      this.euler.set(this.basePitch, this.baseYaw, 0, 'YXZ');
      this.instance.quaternion.setFromEuler(this.euler);
      this.instance.updateMatrixWorld();
    }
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
    if (this.benchmarkLocked) {
      this.instance.position.copy(this.basePosition);
      this.euler.set(this.basePitch, this.baseYaw, 0, 'YXZ');
      this.instance.quaternion.setFromEuler(this.euler);
      return;
    }

    // Exponentially damped mouse smoothing
    const damp = 1 - Math.exp(-delta * 2.4);
    this.currentMouseX += (this.targetMouseX - this.currentMouseX) * damp;
    this.currentMouseY += (this.targetMouseY - this.currentMouseY) * damp;

    const motionAmp = reducedMotion ? 0.15 : 1.0;
    // Ultra-gentle human breathing cadence (~0.14 Hz) with tiny micro-sway in heavy wind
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
