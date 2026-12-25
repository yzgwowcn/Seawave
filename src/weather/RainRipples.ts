import { EnvironmentState } from '../environment/EnvironmentState';

/**
 * Coordinates ocean rain-impact ripple intensity and optional screen-space lens droplets.
 * Lens droplets remain disabled by default so webpage foreground typography stays crisp.
 */
export class RainRipples {
  public lensDropsEnabled = false;
  public rippleIntensity = 0;

  public update(state: EnvironmentState): void {
    this.rippleIntensity = Math.min(1, Math.max(0, state.rainIntensity));
  }
}
