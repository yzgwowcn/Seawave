import { MobileBudget } from './MobileBudget';
import { QualitySetting, QualityTier } from '../environment/EnvironmentState';

export interface QualityProfile {
  mobileLite?: boolean;
  tier: QualityTier;
  maxDpr: number;
  resolutionScale: number;
  oceanRadialSegments: number;
  oceanAngularSegments: number;
  useFftOcean: boolean;
  fftSize: number;
  gerstnerWaveCount: number;
  foamSimSize: number;
  microNormalQuality: number; // 2 = High (full stochastic 5-level), 1 = Medium, 0 = Low
  cloudSteps: number;
  cloudResolutionScale: number;
  rainCount: number;
  /** Open-ocean GPU launch slots, one jet and one mist quad per active slot */
  sprayCount: number;
  /** V4.2 Impact-triggered coastal rock splash particle slots */
  rockSplashCount: number;
  /** V4.2 Local coastal interaction grid dimensions */
  coastGridX: number;
  coastGridZ: number;
  coastSdfSlices: number;
  /** V4.2 Underwater rock refraction query step count (0 = rock-base approximation on Low) */
  underwaterRockSteps: number;
  bloomEnabled: boolean;
}

export const QUALITY_PROFILES: Record<QualityTier, QualityProfile> = {
  high: {
    tier: 'high',
    maxDpr: 2.0,
    resolutionScale: 1.0,
    oceanRadialSegments: 192,
    oceanAngularSegments: 236,
    useFftOcean: true,
    fftSize: 128,
    gerstnerWaveCount: 24,
    foamSimSize: 1024,
    microNormalQuality: 2,
    cloudSteps: 40,
    cloudResolutionScale: 0.5,
    rainCount: 4200,
    sprayCount: 8192,
    rockSplashCount: 400,
    coastGridX: 480,
    coastGridZ: 320,
    coastSdfSlices: 32,
    underwaterRockSteps: 6,
    bloomEnabled: true,
  },
  medium: {
    tier: 'medium',
    maxDpr: 1.5,
    resolutionScale: 0.9,
    oceanRadialSegments: 132,
    oceanAngularSegments: 164,
    useFftOcean: false,
    fftSize: 64,
    gerstnerWaveCount: 18,
    foamSimSize: 512,
    microNormalQuality: 1,
    cloudSteps: 22,
    cloudResolutionScale: 0.4,
    rainCount: 2200,
    sprayCount: 4096,
    rockSplashCount: 225,
    coastGridX: 240,
    coastGridZ: 160,
    coastSdfSlices: 20,
    underwaterRockSteps: 3,
    bloomEnabled: true,
  },
  low: {
    tier: 'low',
    maxDpr: 1.25,
    resolutionScale: 0.78,
    oceanRadialSegments: 88,
    oceanAngularSegments: 110,
    useFftOcean: false,
    fftSize: 64,
    gerstnerWaveCount: 12,
    foamSimSize: 256,
    microNormalQuality: 0,
    cloudSteps: 12,
    cloudResolutionScale: 0.32,
    rainCount: 900,
    sprayCount: 0,
    rockSplashCount: 95,
    coastGridX: 120,
    coastGridZ: 80,
    coastSdfSlices: 12,
    underwaterRockSteps: 0,
    bloomEnabled: false,
  },
};

const MOBILE_LOW = { ...QUALITY_PROFILES.low, mobileLite: true };

export class QualityManager {
  readonly budget = new MobileBudget();
  get mobileAuto(){return this.setting==='auto' && this.budget.mobile;}
  public setting: QualitySetting;
  public currentTier: QualityTier;
  public dynamicScale = 1.0;
  public isSoftwareRenderer = false;
  public gpuInfo = 'Unknown GPU';

  private lowFpsTimer = 0;
  private highFpsTimer = 0;
  private listeners: Array<(profile: QualityProfile, tierChanged: boolean) => void> = [];

  constructor(setting: QualitySetting = 'auto') {
    this.setting = setting;
    this.currentTier = setting === 'auto' ? this.detectInitialTier() : setting;
  }

  public get profile(): QualityProfile {
    if (this.budget.mobile && this.currentTier === 'low') return MOBILE_LOW;
    return QUALITY_PROFILES[this.currentTier];
  }

  public inspectWebGL(gl: WebGL2RenderingContext): void {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const renderer = String(
        gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || ''
      );
      this.gpuInfo = renderer || 'WebGL2';
      if (/swiftshader|llvmpipe|software|mesa offscreen/i.test(renderer)) {
        this.isSoftwareRenderer = true;
      }
    }
  }

  public setSetting(setting: QualitySetting): void {
    if (setting === this.setting) return;
    const before=this.mobileAuto;
    this.setting = setting;
    this.budget.reset();
    this.lowFpsTimer = this.highFpsTimer = 0;
    const nextTier = setting === 'auto' ? this.detectInitialTier() : setting;
    const tierChanged = nextTier !== this.currentTier;
    if (tierChanged || this.dynamicScale !== 1 || before!==this.mobileAuto) {
      this.currentTier = nextTier;
      this.dynamicScale = 1.0;
      this.emitChange(tierChanged);
    }
  }

  public onChange(cb: (profile: QualityProfile, tierChanged: boolean) => void): () => void {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((fn) => fn !== cb);
    };
  }

  /**
   * Adaptive quality & dynamic resolution scaler (only active in 'auto' mode
   * on hardware GPUs so manual presets stay rock-steady).
   */
  // Returns true for a scale-only resize. Tier changes notify listeners directly.
  public update(deltaSec: number, smoothedFps: number): boolean {
    if (this.setting !== 'auto' || this.isSoftwareRenderer) return false;

    let scaleChanged = false;
    if (smoothedFps < 45) {
      this.lowFpsTimer += deltaSec;
      this.highFpsTimer = 0;
      if (this.lowFpsTimer > (smoothedFps < 25 ? 0.8 : 1.8)) {
        this.lowFpsTimer = 0;
        if (this.dynamicScale > 0.78) {
          this.dynamicScale = Math.max(0.75, this.dynamicScale - (smoothedFps < 25 ? 0.2 : 0.1));
          scaleChanged = true;
        } else if (this.currentTier === 'high') {
          this.currentTier = 'medium';
          this.dynamicScale = 1.0;
          this.emitChange(true);
        } else if (this.currentTier === 'medium') {
          this.currentTier = 'low';
          this.dynamicScale = 1.0;
          this.emitChange(true);
        }
      }
    } else if (smoothedFps > 56 && this.dynamicScale < 1.0) {
      this.highFpsTimer += deltaSec;
      this.lowFpsTimer = 0;
      if (this.highFpsTimer > 5.0) {
        this.highFpsTimer = 0;
        this.dynamicScale = Math.min(1.0, this.dynamicScale + 0.08);
        scaleChanged = true;
      }
    } else {
      this.lowFpsTimer = Math.max(0, this.lowFpsTimer - deltaSec * 0.5);
      this.highFpsTimer = 0;
    }

    return scaleChanged;
  }

  public getEffectivePixelRatio(): number {
    const nativeDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if(this.mobileAuto && typeof window!=='undefined')return this.budget.ratios(innerWidth,innerHeight,nativeDpr).output;
    const p = this.profile;
    return Math.min(nativeDpr, p.maxDpr) * p.resolutionScale * this.dynamicScale;
  }

  private detectInitialTier(): QualityTier {
    if (typeof navigator === 'undefined') return 'high';
    const cores = navigator.hardwareConcurrency || 4;
    if (this.budget.mobile) return 'low';
    if (cores <= 2) return 'medium';
    return 'high';
  }

  private emitChange(tierChanged: boolean): void {
    const p = this.profile;
    for (const cb of this.listeners) cb(p, tierChanged);
  }
}
