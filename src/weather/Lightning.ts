import { EnvironmentState } from '../environment/EnvironmentState';

/**
 * Natural stochastic distant storm lightning generator.
 * Produces organic double-stroke cloud-sheet flashes at non-fatiguing random intervals
 * (roughly 7-16s apart in storm mode) and supports being completely disabled.
 */
export class Lightning {
  private cooldown = 4.5;
  private strikeAge = -1;
  private strikeDuration = 0.45;
  private strikePeak = 1.0;

  public triggerNow(state: EnvironmentState): void {
    if (!state.lightningEnabled) return;
    this.startStrike(state);
  }

  public update(state: EnvironmentState, deltaSec: number): void {
    if (!state.lightningEnabled || state.lightningFrequency <= 0.05) {
      state.lightningFlash = Math.max(0, state.lightningFlash - deltaSec * 6.0);
      this.strikeAge = -1;
      return;
    }

    if (this.strikeAge >= 0) {
      this.strikeAge += deltaSec;
      const t = this.strikeAge / this.strikeDuration;

      if (t >= 1.0) {
        this.strikeAge = -1;
        state.lightningFlash = 0;
      } else {
        // Primary flash + realistic brief secondary restrike
        const mainPulse = Math.exp(-Math.pow((t - 0.08) / 0.065, 2.0));
        const restrike = 0.65 * Math.exp(-Math.pow((t - 0.34) / 0.09, 2.0));
        const tail = 0.22 * Math.exp(-t * 3.8);
        state.lightningFlash = Math.min(
          1.0,
          (mainPulse + restrike + tail) * this.strikePeak
        );
      }
      return;
    }

    state.lightningFlash = 0;
    this.cooldown -= deltaSec;
    if (this.cooldown <= 0) {
      this.startStrike(state);
      // Mean interval derived from lightningFrequency (events/min), randomized cleanly
      const meanSec = 60.0 / Math.max(0.5, state.lightningFrequency);
      this.cooldown = meanSec * (0.55 + Math.random() * 0.95);
    }
  }

  private startStrike(state: EnvironmentState): void {
    this.strikeAge = 0;
    this.strikeDuration = 0.36 + Math.random() * 0.24;
    this.strikePeak = 0.72 + Math.random() * 0.38;

    // Position distant storm flash organically along the far cloud horizon
    const azim = (Math.random() - 0.5) * 1.15; // roughly -33 deg to +33 deg
    const elev = 0.14 + Math.random() * 0.22;
    state.lightningDirection
      .set(Math.sin(azim), elev, -Math.cos(azim))
      .normalize();
  }
}
