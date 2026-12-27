import { CLOUD_PROFILES, CloudProfile } from './CloudProfiles';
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
  | 0 // 01. Final Rendering
  | 1 // 02. Wave Height Field
  | 2 // 03. Macro Wave Normal
  | 3 // 04. Micro Normal
  | 4 // 05. Individual Normal Layer A (Level 3 Surface Ripples)
  | 5 // 06. Individual Normal Layer B (Level 4 Micro Wind Ripples)
  | 6 // 07. Individual Normal Layer C (Level 5 Capillary Waves)
  | 7 // 08. Surface Roughness
  | 8 // 09. Specular Reflection Only
  | 9 // 10. Sky Reflection Only
  | 10 // 11. Water Refraction Only
  | 11 // 12. Seabed Only
  | 12 // 13. Foam Mask
  | 13 // 14. Fresnel Factor
  | 14 // 15. UV / World Coordinate Visualization
  | 15 // 16. Foam Density
  | 16 // 17. Foam Thickness
  | 17 // 18. Subsurface Bubble Concentration
  | 18 // 19. Foam History (Ping-Pong RT RGBA)
  | 19 // 20. Wave Jacobian Determinant
  | 20 // 21. Spatial Wind Variation Field
  | 21 // 22. Wireframe
  | 22 // 23. Displaced Position
  | 23 // 24. Surface Slope
  | 24 // 25. Triangle Stretch Ratio
  | 25 // 26. Foam UV
  | 26 // 27. Normal Direction (Final Combined N)
  | 27 // 28. LOD Level Debug
  | 28 // 29. Distance Fade
  | 29 // 30. Normal Variance
  | 30 // 31. Foam Simulation Bounds
  | 31 // 32. Fog Factor
  | 32 // 33. Foam Generation
  | 33 // 34. Foam Age (Freshness Stage)
  | 34 // 35. Foam Micro Detail
  | 35 // 36. Final Foam Lighting
  | 36 // 37. Rock Slice & Zero Contour (SDF)
  | 37 // 38. Real Waterline & Rock Base Profile
  | 38 // 39. Local Coastal Velocity (n/t + arrows)
  | 39 // 40. Collision Injection (vIn / rise / I)
  | 40 // 41. Local Rock Foam History (R/G/B/A)
  | 41 // 42. Foam Composition (Global/Instant/Local/Weight)
  | 42 // 43. Rock Wetness Memory & Rain Separation
  | 43 // 44. Rock Splash Particle Events
  | 44 // 45. Underwater Rock Hit & Contact Shadow
  | 45 // 46. Actual Triangle Area Ratio (Jtri)
  | 46 // 47. Projected sunlight
  | 47  // 48. Reflected waves
  | 48  // 49. Waterline occlusion
  | 49  // 50. Inundation, film and damp sand
  | 50; // 51. Cloud transmission at the receiver

export interface OceanDebugSwitches {
  enableMacroWave: boolean;
  enableMicroWave: boolean;
  enableNormalLayerA: boolean;
  enableNormalLayerB: boolean;
  enableNormalLayerC: boolean;
  enableSpecular: boolean;
  enableReflection: boolean;
  enableRefraction: boolean;
  enableCaustics: boolean;
  enableFoam: boolean;
  // V4.2 Coastal Interaction switches (separate simulation vs display)
  enableCoastContact: boolean;
  enableCoastFlow: boolean;
  enableCoastFoam: boolean;
  enableCoastWetness: boolean;
  enableCoastSplash: boolean;
  enableUnderwaterRockRefraction: boolean;
  pauseFoamInjection: boolean;
}

export interface EnvironmentState extends OceanDebugSwitches {
  // Wind & Dynamics
  windSpeed: number; // m/s (1 - 30)
  windDirection: number; // radians in XZ plane (0 = +Z toward shore)

  // Ocean Wave Spectrum & V4.1 Wave Dynamics
  waveHeight: number; // significant wave height multiplier (0.2 - 3.2)
  waveLength: number; // characteristic peak wavelength scale (0.5 - 2.0)
  waveSteepness: number; // choppiness / crest sharpness (0.15 - 0.95)
  swellStrength: number; // deep-ocean long-period swell amplitude (0.1 - 2.5)
  swellAmplitude: number; // V4.1 independent swell amplitude multiplier (0.0 - 2.5)
  swellDirection: number; // V4.1 independent swell angle radians (-PI..PI)
  windWaveAmplitude: number; // V4.1 wind-wave amplitude multiplier (0.0 - 2.5)
  waveDirectionSpread: number; // V4.1 directional spectrum spread (0.15 - 1.6)
  waveGroupStrength: number; // V4.1 wave packet/group modulation strength (0.0 - 1.0)
  waveGroupScale: number; // V4.1 spatial wavelength scale of wave groups (0.4 - 2.5)
  crestSharpness: number; // V4.1 trochoidal/Stokes crest peaking (0.0 - 1.2)
  waveAsymmetry: number; // V4.1 forward-face steepening asymmetry (0.0 - 1.2)
  waveShadowStrength: number; // V4.1 heightfield wave self-shadowing (0.0 - 1.2)
  crestTransmission: number; // V4.1 backlit crest subsurface transmission (0.0 - 2.0)

  // V4.1 Ocean Surface Micro-Normals, Stochastic Tiling & Spatial Wind
  surfaceRoughness: number; // base capillary/microsurface roughness (0.01 - 0.5)
  microNormalStrength: number; // overall micro-normal intensity (0.0 - 2.0)
  microNormalScale: number; // spatial frequency multiplier (0.4 - 2.5)
  normalDirectionSpread: number; // angular cone spread for stochastic rotations (0.0 - 1.4)
  normalAnisotropy: number; // wind-aligned ripple elongation ratio (0.7 - 2.5)
  normalWarpStrength: number; // domain-warp displacement strength (0.0 - 1.5)
  normalWarpScale: number; // domain-warp frequency multiplier (0.4 - 2.5)
  stochasticSampling: number; // 0 = direct tiled, 1 = triangle-grid stochastic tiling
  localWindStrength: number; // spatial wind gust variation amplitude (0.0 - 1.2)
  localWindScale: number; // spatial wind patch scale multiplier (0.4 - 2.5)
  normalVariance: number; // Toksvig filtered-normal variance -> roughness factor (0.0 - 2.0)
  specularFiltering: number; // footprint/grazing specular anti-aliasing filter (0.0 - 2.0)

  // V4.1.1 Close-Range Micro-Detail Physical Parameters
  microDetailStrength: number; // physical micro-ripple slope amplitude multiplier (0.0 - 2.5)
  microDetailScale: number; // physical spatial frequency multiplier for 2-100cm ripples (0.4 - 2.5)
  microDetailFiltering: number; // anisotropic Nyquist & mip-grad filtering scale (0.2 - 2.5)
  normalVarianceStrength: number; // Toksvig unresolved-slope variance -> GGX roughness gain (0.0 - 2.5)
  domainWarpStrength: number; // organic micro-ripple domain-warp amplitude (0.0 - 1.5)
  surfaceDetailSharpness: number; // physical wavelet crest sharpening & high-octave weight (0.2 - 2.0)

  // Multi-Scale Foam, Thickness, 3-Stage Lifecycle & Subsurface Bubbles (V4.1)
  foamCoverage: number; // overall foam coverage multiplier (0.0 - 1.5)
  foamDensity: number; // internal optical density multiplier (0.2 - 2.0)
  foamThickness: number; // physical foam thickness scale (0.2 - 2.5)
  foamExtinction: number; // Beer-Lambert optical extinction kappa (0.5 - 6.0)
  foamBrightness: number; // linear albedo brightness scale (0.4 - 1.4)
  foamOpacity: number; // maximum foam blend opacity (0.2 - 1.0)
  foamMacroScale: number; // 0.3 - 3m macro distribution spatial scale (0.4 - 2.5)
  foamMesoScale: number; // 3 - 30cm torn web & ribbon spatial scale (0.4 - 2.5)
  foamMicroScale: number; // mm - cm bubble cluster texture scale (0.4 - 2.5)
  foamBubbleSize: number; // bubble cell size & pore ratio (0.4 - 2.0)
  foamPorosity: number; // internal seawater hole/cutout strength (0.0 - 1.0)
  foamEdgeSharpness: number; // lacy edge crispness (0.1 - 1.0)
  foamDistortion: number; // domain warp & shear tearing strength (0.0 - 1.5)
  freshFoamDuration: number; // Stage 1 Fresh foam duration in seconds (0.2 - 2.0)
  matureFoamDuration: number; // Stage 2 Mature foam duration in seconds (0.8 - 6.0)
  foamLifetime: number; // persistent foam lifetime multiplier (0.3 - 2.5)
  foamDecay: number; // dissipation rate multiplier (0.3 - 2.5)
  foamAdvection: number; // water current & wind drift speed (0.0 - 2.5)
  foamFragmentation: number; // breakup into fine threads during decay (0.0 - 1.2)
  foamNormalStrength: number; // 3D bubble & thickness gradient normal relief (0.0 - 1.5)
  foamRoughness: number; // diffuse micro-bubble surface roughness (0.3 - 0.98)
  whitecapThreshold: number; // Jacobian/curvature breaking threshold (0.15 - 0.95)
  whitecapIntensity: number; // open-ocean breaking crown strength (0.0 - 2.0)
  shoreFoamWidth: number; // shoreline swash & surf zone width scale (0.3 - 2.0)
  shoreFoamIntensity: number; // shoreline & rock collision surf intensity (0.0 - 2.0)
  sprayIntensity: number; // wind-blown crest spindrift & mist (0.0 - 1.5)

  // V4.1 Submerged Bubble Layer & Aerated Water Optics
  bubbleConcentration: number; // underwater entrained bubble density (0.0 - 2.0)
  bubbleScattering: number; // underwater turquoise-milky scattering strength (0.0 - 2.5)
  bubbleLifetime: number; // subsurface bubble persistence multiplier (0.3 - 2.5)
  bubbleDiffusion: number; // lateral spreading rate of submerged bubble clouds (0.2 - 2.5)
  bubbleDepth: number; // characteristic entrained bubble cloud depth in meters (0.2 - 2.5)

  // Sky & Clouds
  cloudProfile: CloudProfile;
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

  // V4.2 / V4.2.1 Coastal Rock-Wave Interaction Parameters
  coastImpactThreshold: number; // incident velocity threshold m/s (0.02 - 0.8)
  coastImpactBandwidth: number; // contact band width m (0.14 - 0.65)
  coastFoamLifetime: number; // local rock foam e-folding tau s (1.0 - 8.0)
  coastWakeStrength: number; // leeward shear & eddy deflection gain (0.0 - 2.0)
  coastWetDryTime: number; // rock wetness drying tau s (2.0 - 14.0)
  coastSplashMultiplier: number; // impact splash emission & lift multiplier (0.0 - 2.5)
  coastSliceHeight: number; // SDF slice inspection height m (-1.8 - 0.85)
  coastHistoryChannel: number; // 0=Density, 1=Freshness, 2=Bubbles, 3=Thickness
  coastFoamDiagMode: number; // View 41 sub-mode: 0=ComposeRGB, 1=localAdd, 2=webMask, 3=finalAlpha, 4=localDiff
  useFftVelocity: boolean; // Include previous-frame FFT spectral horizontal velocity in coastSurface pass

  // Diagnostic Shader Debug View
  debugView: OceanDebugView;
}

export function createDefaultFoamParams() {
  return {
    // V4.1 Ocean Surface defaults
    microNormalStrength: 1.0,
    microNormalScale: 1.0,
    normalDirectionSpread: 0.58,
    normalAnisotropy: 1.26,
    normalWarpStrength: 0.58,
    normalWarpScale: 1.0,
    stochasticSampling: 1.0,
    localWindStrength: 0.68,
    localWindScale: 1.0,
    normalVariance: 1.0,
    specularFiltering: 1.0,

    // V4.1.1 Close-Range Micro-Detail defaults (restores crisp 2-8cm / 8-30cm / 30-100cm wind ripples)
    microDetailStrength: 1.15,
    microDetailScale: 1.0,
    microDetailFiltering: 0.85,
    normalVarianceStrength: 1.0,
    domainWarpStrength: 0.36,
    surfaceDetailSharpness: 1.15,

    // V4.1 Wave Dynamics defaults
    swellAmplitude: 1.05,
    swellDirection: 0.30,
    windWaveAmplitude: 1.05,
    waveDirectionSpread: 0.64,
    waveGroupStrength: 0.58,
    waveGroupScale: 1.0,
    crestSharpness: 0.68,
    waveAsymmetry: 0.56,
    waveShadowStrength: 0.72,
    crestTransmission: 0.92,

    // V4.1 Foam Material & Subsurface Bubbles defaults
    foamDensity: 1.05,
    foamThickness: 1.0,
    foamExtinction: 2.65,
    foamBrightness: 0.94,
    foamOpacity: 0.95,
    foamMacroScale: 1.0,
    foamMesoScale: 1.0,
    foamMicroScale: 1.0,
    foamBubbleSize: 1.0,
    foamPorosity: 0.62,
    foamEdgeSharpness: 0.68,
    foamDistortion: 0.68,
    freshFoamDuration: 0.8,
    matureFoamDuration: 2.6,
    foamLifetime: 1.0,
    foamDecay: 1.0,
    foamAdvection: 1.0,
    foamFragmentation: 0.72,
    foamNormalStrength: 0.82,
    foamRoughness: 0.80,
    whitecapThreshold: 0.68,
    whitecapIntensity: 0.55,
    shoreFoamWidth: 1.0,
    shoreFoamIntensity: 0.88,
    bubbleConcentration: 0.88,
    bubbleScattering: 1.05,
    bubbleLifetime: 1.0,
    bubbleDiffusion: 1.0,
    bubbleDepth: 0.85,

    // V4.2 / V4.2.1 Coastal Rock-Wave Interaction defaults
    coastImpactThreshold: 0.10,
    coastImpactBandwidth: 0.24,
    coastFoamLifetime: 3.4,
    coastWakeStrength: 0.85,
    coastWetDryTime: 6.5,
    coastSplashMultiplier: 1.0,
    coastSliceHeight: 0.05,
    coastHistoryChannel: 0,
    coastFoamDiagMode: 0,
    useFftVelocity: true,

    // 10 Diagnostic Layer Switches + 7 Coastal Interaction Switches (all ON except pauseFoamInjection)
    enableMacroWave: true,
    enableMicroWave: true,
    enableNormalLayerA: true,
    enableNormalLayerB: true,
    enableNormalLayerC: true,
    enableSpecular: true,
    enableReflection: true,
    enableRefraction: true,
    enableCaustics: true,
    enableFoam: true,
    enableCoastContact: true,
    enableCoastFlow: true,
    enableCoastFoam: true,
    enableCoastWetness: true,
    enableCoastSplash: true,
    enableUnderwaterRockRefraction: true,
    pauseFoamInjection: false,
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
    cloudProfile: { ...CLOUD_PROFILES.sunny },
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
    cloudProfile: { ...src.cloudProfile },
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
