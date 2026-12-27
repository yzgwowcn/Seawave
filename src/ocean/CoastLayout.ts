import * as THREE from 'three';

export type RockShapeKind =
  | 'wide_ridge'
  | 'low_slab'
  | 'fault_crown'
  | 'slot_bench';

export interface CoastalRockDef {
  id: string;
  label: string;
  seed: number;
  x: number;
  z: number;
  radius: number;
  height: number;
  strataTiltDeg: number;
  strataAzimuthDeg: number;
  shape: RockShapeKind;
  /** Target crown elevation in world meters (preserving V4.1.1 above-water silhouette scale) */
  crownY: number;
}

/**
 * Single source of truth for the four foreground coastal rock clusters.
 * Preserves the exact V4.1.1 flanking composition (open central corridor)
 * while defining distinct geological silhouettes and deterministic seeds.
 */
export const COASTAL_ROCKS: CoastalRockDef[] = [
  {
    id: 'left_main',
    label: 'Left Main Rock',
    seed: 1011,
    x: -6.8,
    z: 1.8,
    radius: 1.55,
    height: 0.62,
    strataTiltDeg: 14,
    strataAzimuthDeg: 28,
    shape: 'wide_ridge',
    crownY: 0.48,
  },
  {
    id: 'left_sub',
    label: 'Left Sub Rock',
    seed: 2027,
    x: -4.9,
    z: 3.4,
    radius: 0.85,
    height: 0.34,
    strataTiltDeg: 10,
    strataAzimuthDeg: 112,
    shape: 'low_slab',
    crownY: 0.22,
  },
  {
    id: 'right_main',
    label: 'Right Main Rock',
    seed: 3041,
    x: 7.4,
    z: -0.4,
    radius: 1.85,
    height: 0.74,
    strataTiltDeg: 21,
    strataAzimuthDeg: -42,
    shape: 'fault_crown',
    crownY: 0.62,
  },
  {
    id: 'right_sub',
    label: 'Right Sub Rock',
    seed: 4057,
    x: 5.6,
    z: 3.1,
    radius: 0.95,
    height: 0.36,
    strataTiltDeg: 16,
    strataAzimuthDeg: 64,
    shape: 'slot_bench',
    crownY: 0.26,
  },
];

/**
 * Local world-space interaction domain covering all 4 coastal rocks and adjacent surf.
 * X in [-12, 12] m (24 m wide), Z in [-7, 9] m (16 m deep).
 * Grid resolutions: High 480x320 (5 cm), Medium 240x160 (10 cm), Low 120x80 (20 cm).
 */
export const COAST_BOUNDS = {
  minX: -12.0,
  maxX: 12.0,
  minZ: -7.0,
  maxZ: 9.0,
  sizeX: 24.0,
  sizeZ: 16.0,
  edgeFadeMeters: 1.0,
} as const;

export const GLOBAL_FOAM_FIELD = {
  originX: -80.0,
  originZ: -144.0,
  size: 160.0,
  sideFarEdge0: 0.015,
  sideFarEdge1: 0.22,
  shoreFadeMinMeters: 2.0,
  shoreFadeMaxMeters: 7.0,
} as const;

export const BEACH_MESH_CONFIG = {
  // Retain the original sample spacing and grid phase around the rocks.
  width: 240,
  depth: 65,
  segX: 384,
  segZ: 120,
  centerZ: 20.5,
} as const;

export function smoothstepCPU(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Global foam history weight w(x, z) in rest XZ coordinates (Section 04).
 * Uses independent shore-distance transition in meters so coastal rocks sit at w = 1.0.
 */
export function computeGlobalFoamWeightCPU(x: number, z: number): number {
  const u = (x - GLOBAL_FOAM_FIELD.originX) / GLOBAL_FOAM_FIELD.size;
  const v = (z - GLOBAL_FOAM_FIELD.originZ) / GLOBAL_FOAM_FIELD.size;
  const sideFar = Math.min(Math.min(u, 1.0 - u), v);
  const shoreMeters = (1.0 - v) * GLOBAL_FOAM_FIELD.size;
  return (
    smoothstepCPU(
      GLOBAL_FOAM_FIELD.sideFarEdge0,
      GLOBAL_FOAM_FIELD.sideFarEdge1,
      sideFar
    ) *
    smoothstepCPU(
      GLOBAL_FOAM_FIELD.shoreFadeMinMeters,
      GLOBAL_FOAM_FIELD.shoreFadeMaxMeters,
      shoreMeters
    )
  );
}

export function getCoastlineZCPU(x: number): number {
  return (
    6.65 +
    Math.sin(x * 0.14 + 0.4) * 0.36 +
    Math.cos(x * 0.31 - 0.8) * 0.18 +
    Math.sin(x * 0.065) * 0.55
  );
}

/**
 * Shared analytical seabed elevation Y (matches GLSL `getSeabedHeight` 1:1).
 * Negative = underwater seabed; positive = sloping dry beach.
 */
export function getSeabedHeightCPU(x: number, z: number): number {
  const shoreZ = getCoastlineZCPU(x);
  const distSea = shoreZ - z;
  const beachSlope = -distSea * 0.21;
  const deepDrop = -Math.pow(Math.max(distSea, 0), 1.52) * 0.115;
  const sandbar =
    Math.sin(distSea * 0.65 + Math.sin(x * 0.22) * 1.4) *
    0.06 *
    smoothstepCPU(0, 2.5, distSea) *
    (1 - smoothstepCPU(5, 14, distSea));

  let h = beachSlope + deepDrop + sandbar;
  for (const r of COASTAL_ROCKS) {
    const dx = x - r.x;
    const dz = z - r.z;
    const d = Math.hypot(dx, dz);
    h += Math.exp(-Math.pow(d / (r.radius * 1.45), 2)) * (r.height * 0.55);
  }
  return h;
}

export function duneTrail(z: number) {
  return .66*Math.sin((z-13)*.59) + .21*Math.cos(z*1.12);
}

// Only sculpt the dry shore. The bathymetry used for waves stays unchanged.
export function beachElevation(x:number,z:number) {
  const floor = getSeabedHeightCPU(x,z);
  if (z <= 10) return floor;
  const ridge = smoothstepCPU(.55,2.4,Math.abs(x-duneTrail(z)));
  return floor + smoothstepCPU(10,15,z) * (.06*Math.sin(x*1.9+z)+
    ridge*(.32+.17*Math.sin(x*.91+z*.38)+.12*Math.cos(z*1.18-x*.5)));
}

// Rock construction samples the same few beach triangles thousands of times.
// Keep this cache local to a build so changes to the rock layout take effect.
export function createBeachHeightCache(): Float64Array {
  const { segX, segZ } = BEACH_MESH_CONFIG;
  return new Float64Array((segX + 1) * (segZ + 1)).fill(NaN);
}

function beachVertexY(ix: number, iz: number, cache?: Float64Array): number {
  const { width, depth, segX, segZ, centerZ } = BEACH_MESH_CONFIG;
  const index = iz * (segX + 1) + ix;
  if (cache && !Number.isNaN(cache[index])) return cache[index];
  const x = -width * 0.5 + (ix / segX) * width;
  const z = centerZ - depth * 0.5 + (iz / segZ) * depth;
  const y = beachElevation(x, z);
  if (cache) cache[index] = y;
  return y;
}

/**
 * Evaluates the exact triangle-interpolated Y elevation of the beach PlaneGeometry mesh
 * at world (x, z), matching the grid spacing and origin of BEACH_MESH_CONFIG.
 */
export function getBeachMeshHeightCPU(x: number, z: number, cache?: Float64Array): number {
  const { width, depth, segX, segZ, centerZ } = BEACH_MESH_CONFIG;
  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const minX = -halfW;
  const minZ = centerZ - halfD;

  // Outside beach mesh bounds, fall back to analytical seabed
  if (x < minX || x > halfW || z < minZ || z > centerZ + halfD) {
    return getSeabedHeightCPU(x, z);
  }

  const fx = ((x - minX) / width) * segX;
  const fz = ((z - minZ) / depth) * segZ;
  const ix = Math.max(0, Math.min(segX - 1, Math.floor(fx)));
  const iz = Math.max(0, Math.min(segZ - 1, Math.floor(fz)));
  const tx = fx - ix;
  const tz = fz - iz;

  const y10 = beachVertexY(ix + 1, iz, cache);
  const y01 = beachVertexY(ix, iz + 1, cache);
  // PlaneGeometry splits each quad along diagonal (x1, z0) <-> (x0, z1)
  if (tx + tz <= 1.0) {
    const y00 = beachVertexY(ix, iz, cache);
    return y00 + tx * (y10 - y00) + tz * (y01 - y00);
  }
  const y11 = beachVertexY(ix + 1, iz + 1, cache);
  return y11 + (1.0 - tx) * (y01 - y11) + (1.0 - tz) * (y10 - y11);
}

/**
 * Deterministic camera presets (Section 12.2) for repeatable A/B captures and diagnostics.
 */
export type CoastCameraPresetId = 'C0' | 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7' | 'C8' | 'C9' | 'C10' | 'C11';

export interface CoastCameraPreset {
  id: CoastCameraPresetId;
  label: string;
  position: [number, number, number];
  target?: [number, number, number];
  pitchDeg?: number;
  yawDeg?: number;
  fov: number;
}

export const COAST_CAMERA_PRESETS: Record<CoastCameraPresetId, CoastCameraPreset> = {
  C0: {
    id: 'C0',
    label: 'Classic Coastal Framing',
    position: [0, 2.15, 10.0],
    pitchDeg: -4.8,
    yawDeg: 0,
    fov: 50,
  },
  C1: {
    id: 'C1',
    label: 'Overhead 35 deg Surf View',
    position: [0, 2.15, 10.0],
    pitchDeg: -35.0,
    yawDeg: 0,
    fov: 50,
  },
  C2: {
    id: 'C2',
    label: 'Right Rock Cluster Closeup',
    position: [5.2, 2.4, 8.2],
    target: [6.5, 0.0, 1.3],
    fov: 50,
  },
  C3: {
    id: 'C3',
    label: 'Left Rock Cluster Closeup',
    position: [-5.1, 2.1, 8.2],
    target: [-5.9, 0.0, 2.5],
    fov: 50,
  },
  C4: {
    id: 'C4',
    label: 'Low Angle Right Main Rock',
    position: [3.6, 1.15, 6.2],
    target: [7.4, 0.2, -0.4],
    fov: 50,
  },
  C7: { id:'C7', label:'Dune trail', position:[.2,3.78,19.6], pitchDeg:-12, fov:58 },
  C8: { id:'C8', label:'Marram grass', position:[-.63,2.34,15.45], pitchDeg:-7, yawDeg:16, fov:54 },
  // The lens panel reports clearance from sand and clockwise azimuth.
  C10: {
    id: 'C10', label: 'Headland',
    position: [-7, getBeachMeshHeightCPU(-7, 19) + 2.35, 19],
    pitchDeg: -10, yawDeg: -27.5, fov: 61,
  },
  C11: { id:'C11', label:'Coastal shrub', position:[-1.8,3.08,17.15], target:[-2.86,2.97,15.87], fov:46 },
  C9: { id:'C9', label:'Coastal overlook', position:[-7,6.8,19], pitchDeg:-18, yawDeg:-30, fov:61 },
  C6: {
    id: 'C6',
    label: 'Cloud Deck and Sea Reflection',
    position: [0, 2.15, 10.0],
    pitchDeg: 9,
    yawDeg: 0,
    fov: 56,
  },
  C5: {
    id: 'C5',
    label: 'Right Rock Profile Cross-Section',
    position: [1.8, 0.9, 1.4],
    target: [7.0, -0.35, 1.0],
    fov: 46,
  },
};

export function worldXZToCoastUV(
  x: number,
  z: number,
  target = new THREE.Vector2()
): THREE.Vector2 {
  return target.set(
    (x - COAST_BOUNDS.minX) / COAST_BOUNDS.sizeX,
    (z - COAST_BOUNDS.minZ) / COAST_BOUNDS.sizeZ
  );
}
