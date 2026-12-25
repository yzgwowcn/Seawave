import * as THREE from 'three';

export type WeatherPresetName =
  | 'sunny'
  | 'windy'
  | 'overcast'
  | 'rainy'
  | 'storm'
  | 'sunset';

export type QualityTier = 'high' | 'medium' | 'low';
export type QualitySetting = 'auto' | QualityTier;

export type OceanDebugView =
  | 0 // Normal Render
  | 1 // Foam Generation Mask
  | 2 // Foam Density
  | 3 // Foam Porosity
  | 4 // Foam History (Ping-Pong RT)
  | 5 // Wave Jacobian
  | 6 // Wave Curvature
  | 7 // Surface Normal
  | 8 // Surface Roughness
  | 9 // Water Depth
  | 10; // Shoreline Distance

export interface EnvironmentState {
  // Wind & Dynamics
  windSpeed: number; // m/s (1 - 30)
  windDirection: number; // radians in XZ plane (0 = +Z toward shore)

  // Ocean Wave Spectrum
  waveHeight: number; // significant wave height multiplier (0.2 - 3.2)
  waveLength: number; // characteristic peak wavelength scale (0.5 - 2.0)
  waveSteepness: number; // choppiness / crest sharpness (0.15 - 0.92)
  swellStrength: number; // deep-ocean long-period swell amplitude (0.1 - 2.5)
  surfaceRoughness: number; // base capillary/microsurface roughness (0.01 - 0.5)

  // Multi-Scale Foam, Whitecaps & Spray (Photorealism V2)
  foamCoverage: number; // overall foam coverage multiplier (0.0 - 1.5)
  foamDensity: number; // internal optical thickness multiplier (0.2 - 2.0)
  foamBrightness: number; // linear albedo brightness scale (0.4 - 1.4)
  foamOpacity: number; // maximum foam blend opacity (0.2 - 1.0)
  foamMacroScale: number; // 0.3 - 3m macro distribution spatial scale (0.4 - 2.5)
  foamMesoScale: number; // 3 - 30cm torn web & ribbon spatial scale (0.4 - 2.5)
  foamMicroScale: number; // mm - cm bubble cluster texture scale (0.4 - 2.5)
  foamBubbleSize: number; // bubble cell size & pore ratio (0.4 - 2.0)
  foamPorosity: number; // internal seawater hole/cutout strength (0.0 - 1.0)
  foamEdgeSharpness: number; // lacy edge crispness (0.1 - 1.0)
  foamDistortion: number; // domain warp & shear tearing strength (0.0 - 1.5)
  foamLifetime: number; // persistent foam lifetime multiplier (0.3 - 2.5)
  foamDecay: number; // dissipation rate multiplier (0.3 - 2.5)
  foamAdvection: number; // water current & wind drift speed (0.0 - 2.5)
  foamFragmentation: number; // breakup into fine threads during decay (0.0 - 1.2)
  foamNormalStrength: number; // 3D bubble & foam ridge normal relief (0.0 - 1.5)
  foamRoughness: number; // diffuse micro-bubble surface roughness (0.3 - 0.98)
  whitecapThreshold: number; // Jacobian/curvature breaking threshold (0.15 - 0.95)
  whitecapIntensity: number; // open-ocean breaking crown strength (0.0 - 2.0)
  shoreFoamWidth: number; // shoreline swash & surf zone width scale (0.3 - 2.0)
  shoreFoamIntensity: number; // shoreline & rock collision surf intensity (0.0 - 2.0)
  sprayIntensity: number; // wind-blown crest spindrift & mist (0.0 - 1.5)

  // Sky & Clouds
  cloudCoverage: number; // 0.0 (clear) - 1.0 (overcast)
  cloudDensity: number; // optical thickness (0.0 - 1.5)
  cloudSpeed: number; // advection speed multiplier (0.1 - 3.0)

  // Sun & Atmosphere
  sunElevation: number; // degrees (-2 to 75)
  sunAzimuth: number; // degrees relative to -Z ocean horizon (-180 to 180)
  sunIntensity: number; // direct sunlight multiplier (0.0 - 2.0)
  skyTurbidity: number; // Rayleigh/Mie aerosol turbidity (1.2 - 12.0)
  fogDensity: number; // marine boundary-layer haze (0.0 - 1.5)
  visibility: number; // meteorological visibility in meters (250 - 18000)

  // Precipitation
  rainIntensity: number; // 0.0 (dry) - 1.0 (torrential)
  rainDirection: THREE.Vector2; // wind-driven horizontal rain slant

  // Ocean Optical Properties
  waterAbsorption: THREE.Vector3; // RGB Beer-Lambert extinction (m^-1)
  waterScattering: THREE.Color; // subsurface in-scattering hue (linear)
  waterTurbidity: number; // suspended sediment / plankton scattering (0.0 - 1.0)

  // Tone Mapping & Color Grading
  exposure: number; // ACES Filmic exposure (0.4 - 1.8)
  colorTemperature: number; // Kelvin (3200K warm sunset - 8200K storm)

  // Dynamic Transient Weather Effects
  lightningEnabled: boolean;
  lightningFrequency: number; // average events per minute in storm
  lightningFlash: number; // 0..1 instantaneous illumination
  lightningDirection: THREE.Vector3;

  // Diagnostic Shader Debug View
  debugView: OceanDebugView;
}

export function createDefaultFoamParams() {
  return {
    foamDensity: 1.05,
    foamBrightness: 0.94,
    foamOpacity: 0.93,
    foamMacroScale: 1.0,
    foamMesoScale: 1.0,
    foamMicroScale: 1.0,
    foamBubbleSize: 1.0,
    foamPorosity: 0.62,
    foamEdgeSharpness: 0.72,
    foamDistortion: 0.68,
    foamLifetime: 1.0,
    foamDecay: 1.0,
    foamAdvection: 1.0,
    foamFragmentation: 0.72,
    foamNormalStrength: 0.78,
    foamRoughness: 0.78,
    whitecapThreshold: 0.68,
    whitecapIntensity: 0.55,
    shoreFoamWidth: 1.0,
    shoreFoamIntensity: 0.88,
    debugView: 0 as OceanDebugView,
  };
}

export function createDefaultEnvironmentState(): EnvironmentState {
  return {
    windSpeed: 5.2,
    windDirection: 0.48,
    waveHeight: 0.82,
    waveLength: 1.05,
    waveSteepness: 0.46,
    swellStrength: 0.78,
    surfaceRoughness: 0.038,
    foamCoverage: 0.34,
    ...createDefaultFoamParams(),
    sprayIntensity: 0.06,
    cloudCoverage: 0.28,
    cloudDensity: 0.62,
    cloudSpeed: 0.42,
    sunElevation: 19.5,
    sunAzimuth: -10.0,
    sunIntensity: 1.48,
    skyTurbidity: 2.1,
    fogDensity: 0.14,
    visibility: 15000,
    rainIntensity: 0.0,
    rainDirection: new THREE.Vector2(0.06, 0.04),
    waterAbsorption: new THREE.Vector3(0.45, 0.088, 0.034),
    waterScattering: new THREE.Color().setRGB(0.005, 0.072, 0.112),
    waterTurbidity: 0.1,
    exposure: 1.04,
    colorTemperature: 5750,
    lightningEnabled: true,
    lightningFrequency: 0.0,
    lightningFlash: 0.0,
    lightningDirection: new THREE.Vector3(-0.3, 0.25, -0.92).normalize(),
  };
}

export function cloneEnvironmentState(src: EnvironmentState): EnvironmentState {
  return {
    ...src,
    rainDirection: src.rainDirection.clone(),
    waterAbsorption: src.waterAbsorption.clone(),
    waterScattering: src.waterScattering.clone(),
    lightningDirection: src.lightningDirection.clone(),
  };
}

/**
 * Computes unit sun direction vector in world space.
 * Forward ocean horizon is -Z; +X is right; +Y is up.
 */
export function computeSunDirection(
  elevationDeg: number,
  azimuthDeg: number,
  target = new THREE.Vector3()
): THREE.Vector3 {
  const elev = THREE.MathUtils.degToRad(elevationDeg);
  const azim = THREE.MathUtils.degToRad(azimuthDeg);
  const cosElev = Math.cos(elev);
  target.set(
    Math.sin(azim) * cosElev,
    Math.sin(elev),
    -Math.cos(azim) * cosElev
  );
  return target.normalize();
}

/**
 * Converts Kelvin color temperature (2500K - 10000K) to a subtle linear RGB white-balance multiplier.
 * Normalized around 5800K = neutral (1, 1, 1) so presets keep natural photographic tints.
 */
export function kelvinToTint(
  kelvin: number,
  target = new THREE.Color()
): THREE.Color {
  const k = THREE.MathUtils.clamp(kelvin, 2500, 10000);
  const delta = (k - 5800) / 4200;
  if (delta < 0) {
    const w = -delta;
    target.setRGB(1.0 + 0.14 * w, 1.0 - 0.04 * w, 1.0 - 0.22 * w);
  } else {
    target.setRGB(1.0 - 0.12 * delta, 1.0 - 0.03 * delta, 1.0 + 0.1 * delta);
  }
  return target;
}
