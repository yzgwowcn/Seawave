import type { WeatherPresetName } from './EnvironmentState';

// Heights and horizontal cell spans in metres. Values interpolate in weather
// time, independently of the integrated translation of the cloud field.
export interface CloudProfile {
  base: number;
  depth: number;
  span: number;
  rows: number;
  shear: number;
  lift: number;
  swirl: number;
  erosion: number;
  cirrus: number;
  shelf: number;
  fill: number; // diffuse illumination of the cloud underside
}

export const CLOUD_PROFILES: Record<WeatherPresetName, CloudProfile> = {
  // Isolated fair-weather cumuli with generous clear sky.
  sunny:    { base: 1280, depth: 1550, span: 2060, rows: .05, shear: .14, lift: .67, swirl: .29, erosion: .70, cirrus: .08, shelf: 0, fill: 1 },
  // Wind-aligned cloud streets.
  windy:    { base: 1050, depth: 1220, span: 1610, rows: .78, shear: .68, lift: .46, swirl: .55, erosion: 1.08, cirrus: .23, shelf: 0, fill: 1 },
  // A shallow, mostly closed marine stratocumulus deck.
  overcast: { base: 890, depth: 920, span: 1370, rows: .18, shear: .23, lift: .21, swirl: .18, erosion: .45, cirrus: .04, shelf: .06, fill: 1.17 },
  // Low nimbostratus with ragged, sheared fragments at the base.
  rainy:    { base: 580, depth: 1720, span: 1280, rows: .41, shear: .56, lift: .32, swirl: .47, erosion: .84, cirrus: 0, shelf: .29, fill: 1.08 },
  // Lowered rotating shelf, deep convection and a spreading upper canopy.
  storm:    { base: 480, depth: 3950, span: 1690, rows: .28, shear: .90, lift: 1.52, swirl: 1.38, erosion: 1.22, cirrus: 0, shelf: 1, fill: 1.04 },
  // A broken layer below long, backlit ice filaments.
  sunset:   { base: 1610, depth: 980, span: 1830, rows: .24, shear: .42, lift: .33, swirl: .20, erosion: .66, cirrus: .63, shelf: 0, fill: 1 },
};
export const CLOUD_KEYS = Object.keys(CLOUD_PROFILES.sunny) as (keyof CloudProfile)[];
