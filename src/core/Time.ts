/**
 * Continuous monotonic clock with pause/resume, tab-visibility handling,
 * and clamped delta to prevent simulation jumps.
 */
export class Time {
  public elapsed = 0;
  public delta = 0;
  public frameSeconds = 0;
  public smoothedFps = 60;
  public paused = false;

  private lastTimestamp = 0;
  private frameAccumulator = 0;
  private frameCount = 0;
  private reducedMotion = false;

  constructor() {
    this.lastTimestamp = performance.now();
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = mq.matches;
      mq.addEventListener?.('change', (e) => {
        this.reducedMotion = e.matches;
      });
    }
  }

  public get isReducedMotion(): boolean {
    return this.reducedMotion;
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    if (this.paused) {
      this.paused = false;
      this.lastTimestamp = performance.now();
    }
  }

  public tick(now: number = performance.now()): number {
    if (this.paused) {
      this.delta = 0;
      this.lastTimestamp = now;
      return 0;
    }

    const rawDelta = Math.max(0, (now - this.lastTimestamp) * 0.001);
    this.lastTimestamp = now;

    // Clamp large pauses (e.g. background tab) to keep simulation continuous
    const clamped = Math.min(rawDelta, 0.1);
    const motionScale = this.reducedMotion ? 0.45 : 1.0;

    this.frameSeconds = Math.min(rawDelta, 0.25);
    this.delta = clamped * motionScale;
    this.elapsed += this.delta;

    // Update FPS moving average every 0.35s
    if (rawDelta > 0 && rawDelta < 0.5) {
      this.frameAccumulator += rawDelta;
      this.frameCount++;
      if (this.frameAccumulator >= 0.35) {
        const instantFps = this.frameCount / this.frameAccumulator;
        this.smoothedFps = this.smoothedFps * 0.65 + instantFps * 0.35;
        this.frameAccumulator = 0;
        this.frameCount = 0;
      }
    }

    return this.delta;
  }
}
