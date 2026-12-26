import * as THREE from 'three';
import {
  COASTAL_ROCKS,
  CoastalRockDef,
  getBeachMeshHeightCPU,
  createBeachHeightCache,
  getSeabedHeightCPU,
  smoothstepCPU,
} from './CoastLayout';
import { QualityTier } from '../environment/EnvironmentState';

export interface RockWorldMeshData {
  rock: CoastalRockDef;
  /** World-space welded vertex positions [x0,y0,z0, ...] */
  worldPositions: Float32Array;
  /** Strictly closed 2-manifold triangle indices */
  indices: Uint32Array;
  /** Local-space render geometry (positioned at rock.x, 0, rock.z) */
  geometry: THREE.BufferGeometry;
  /** Bounding box in world coordinates */
  bounds: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  };
  /** Index of the first vertex in the bottom seabed-anchoring ring */
  bottomRingStart: number;
  bottomRingCount: number;
  bottomCenterIndex: number;
}

export interface RockAnchoringAudit {
  id: string;
  triangleCount: number;
  vertexCount: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  minY: number;
  maxY: number;
  /** Positive means rock bottom is BELOW seabed by this many meters */
  minBottomEmbedVsAnalytic: number;
  minBottomEmbedVsBeachMesh: number;
  minEdgeMidpointEmbed: number;
  passed: boolean;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CleavagePlane {
  nx: number;
  ny: number;
  nz: number;
  dist: number;
  sharpness: number;
}

function buildCleavagePlanes(rock: CoastalRockDef): CleavagePlane[] {
  const rng = mulberry32(rock.seed + 713);
  const planes: CleavagePlane[] = [];

  if (rock.shape === 'wide_ridge') {
    // Left Main: broad laterally-elongated seaward-sloping ridge with stepped terrace faces
    planes.push(
      { nx: 0.14, ny: 0.86, nz: -0.49, dist: rock.crownY * 0.84, sharpness: 0.062 },
      { nx: -0.58, ny: 0.62, nz: -0.53, dist: rock.radius * 0.70, sharpness: 0.056 },
      { nx: 0.66, ny: 0.52, nz: 0.54, dist: rock.radius * 0.75, sharpness: 0.058 },
      { nx: -0.18, ny: 0.74, nz: 0.65, dist: rock.radius * 0.60, sharpness: 0.066 }
    );
  } else if (rock.shape === 'low_slab') {
    // Left Sub: low fractured rock slab overtoppable by larger waves
    planes.push(
      { nx: -0.22, ny: 0.92, nz: -0.32, dist: rock.crownY * 0.92, sharpness: 0.052 },
      { nx: 0.68, ny: 0.55, nz: -0.48, dist: rock.radius * 0.64, sharpness: 0.056 },
      { nx: -0.62, ny: 0.48, nz: 0.62, dist: rock.radius * 0.66, sharpness: 0.058 }
    );
  } else if (rock.shape === 'fault_crown') {
    // Right Main: strong primary fault plane, obliquely sliced craggy crown
    planes.push(
      { nx: -0.48, ny: 0.82, nz: -0.31, dist: rock.crownY * 0.85, sharpness: 0.048 },
      { nx: 0.52, ny: 0.72, nz: -0.46, dist: rock.radius * 0.72, sharpness: 0.052 },
      { nx: -0.64, ny: 0.44, nz: 0.63, dist: rock.radius * 0.78, sharpness: 0.056 },
      { nx: 0.34, ny: 0.58, nz: 0.74, dist: rock.radius * 0.75, sharpness: 0.058 }
    );
  } else {
    // Right Sub: slot & lower intertidal bench
    planes.push(
      { nx: 0.28, ny: 0.90, nz: -0.33, dist: rock.crownY * 0.90, sharpness: 0.054 },
      { nx: -0.64, ny: 0.52, nz: -0.56, dist: rock.radius * 0.68, sharpness: 0.054 },
      { nx: 0.62, ny: 0.48, nz: 0.62, dist: rock.radius * 0.70, sharpness: 0.056 }
    );
  }

  // Tiny deterministic perturbation to break symmetry without losing identity
  for (const p of planes) {
    const jx = (rng() - 0.5) * 0.04;
    const jz = (rng() - 0.5) * 0.04;
    const len = Math.hypot(p.nx + jx, p.ny, p.nz + jz);
    p.nx = (p.nx + jx) / len;
    p.ny = p.ny / len;
    p.nz = (p.nz + jz) / len;
  }
  return planes;
}

// Reuse each azimuth's silhouette, ridges and cuts across all rings.
function buildRockSector(rock: CoastalRockDef, theta: number) {
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  // Anisotropic planform footprint per geological role
  let aspectX = 1.0;
  let aspectZ = 0.86;
  let yawRad = 0.0;
  if (rock.shape === 'wide_ridge') {
    aspectX = 1.24;
    aspectZ = 0.76;
    yawRad = 0.26;
  } else if (rock.shape === 'low_slab') {
    aspectX = 1.12;
    aspectZ = 0.82;
    yawRad = -0.38;
  } else if (rock.shape === 'fault_crown') {
    aspectX = 1.08;
    aspectZ = 0.94;
    yawRad = -0.22;
  } else {
    aspectX = 0.96;
    aspectZ = 1.06;
    yawRad = 0.42;
  }

  const cY = Math.cos(yawRad);
  const sY = Math.sin(yawRad);
  const dirX = cosT * cY - sinT * sY;
  const dirZ = cosT * sY + sinT * cY;

  const s = rock.seed * 0.0173;

  // Macro polygonal/craggy azimuthal silhouette (angular basalt blocks + ridge spurs)
  let radialEnv =
    0.86 +
    Math.sin(theta * 2.0 + s * 1.1) * 0.11 +
    Math.cos(theta * 3.0 - s * 1.7) * 0.13 +
    Math.sin(theta * 5.0 + s * 2.3) * 0.072 +
    Math.cos(theta * 7.0 - s * 3.1) * 0.036;

  let notchCut = 0.0;
  let benchDrop = 0.0;

  if (rock.shape === 'wide_ridge') {
    // Seaward-facing stepped ledges
    const seaward = Math.max(0, -dirZ);
    radialEnv += seaward * 0.09;
    benchDrop = smoothstepCPU(0.25, 0.75, seaward) * 0.16;
  } else if (rock.shape === 'low_slab') {
    // Asymmetric fractured slab with shallow crest channel
    const ch = Math.exp(-Math.pow((theta - 0.55) / 0.34, 2));
    notchCut = ch * 0.18;
    benchDrop = ch * 0.08;
  } else if (rock.shape === 'fault_crown') {
    // Right Main: prominent concave notch facing seaward-left (~theta = -2.18 rad, width ~0.55m -> >10 SDF cells)
    let dAng = theta - -2.18;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    const mainNotch = Math.exp(-Math.pow(dAng / 0.28, 2));
    // Secondary crisp fracture indentation on shoreward-left flank
    let dAng2 = theta - 2.35;
    while (dAng2 > Math.PI) dAng2 -= Math.PI * 2;
    while (dAng2 < -Math.PI) dAng2 += Math.PI * 2;
    const secNotch = Math.exp(-Math.pow(dAng2 / 0.22, 2));

    notchCut = mainNotch * 0.36 + secNotch * 0.20;
    benchDrop = mainNotch * 0.24;
  } else if (rock.shape === 'slot_bench') {
    // Right Sub: distinct water-trapping slot + broader stepped lower intertidal bench (~0.34m wide -> >6 SDF cells)
    let dAng = theta - -1.85;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    const slot = Math.exp(-Math.pow(dAng / 0.30, 2));
    notchCut = slot * 0.34;
    // Pronounced lower intertidal wave-cut bench on seaward-left half with crisp rocky riser
    const benchSide = smoothstepCPU(-0.15, 0.62, -dirX * 0.68 - dirZ * 0.73);
    benchDrop = benchSide * 0.24 + slot * 0.12;
  }

  // A broken spur and adjacent V-cut, facing the beach. Periodic in theta.
  const jointAngle = rock.shape === 'wide_ridge' ? 1.02 : 2.12 + 0.42 * Math.sin(s);
  const face = dirX * Math.cos(jointAngle) + dirZ * Math.sin(jointAngle);
  const along = dirZ * Math.cos(jointAngle) - dirX * Math.sin(jointAngle);
  const bay = smoothstepCPU(0.90, 1, face) * (1 - smoothstepCPU(0.025, 0.24, Math.abs(along)));
  const spur = smoothstepCPU(0.76, 0.96, face) * (1 - smoothstepCPU(0.07, 0.34, Math.abs(along + 0.32)));
  notchCut += bay * (rock.shape === 'wide_ridge' ? 0.27 : 0.16);
  benchDrop += bay * rock.crownY * 0.18;
  radialEnv += 0.13 * spur;
  radialEnv = Math.max(0.42, radialEnv - notchCut);

  const isSlotBench = rock.shape === 'slot_bench';
  const ridge =
    Math.sin(theta * 3.0 + s * 1.9) * (isSlotBench ? 0.085 : 0.058) +
    Math.cos(theta * 6.0 - s * 2.7) * (isSlotBench ? 0.048 : 0.034);
  const baseX = dirX * rock.radius * aspectX * radialEnv;
  const baseZ = dirZ * rock.radius * aspectZ * radialEnv;
  return { dirX, dirZ, baseX, baseZ, notchCut, benchDrop, ridge };
}

function evaluateRockProfile(
  rock: CoastalRockDef,
  sector: ReturnType<typeof buildRockSector>,
  u: number,
  planes: CleavagePlane[],
  beachCache: Float64Array
) {
  const { dirX, dirZ, baseX, baseZ, notchCut, benchDrop, ridge } = sector;
  const s = rock.seed * 0.0173;
  // Vertical profile from crown (u=0) -> waterline (u=0.58) -> flared seabed skirt (u=1.0)
  const waterU = 0.58;
  let rFrac: number;
  let rawY: number;

  if (u <= waterU) {
    // Above-water angular stepped rocky crown transitioning into steep stratified flanks
    const t = u / waterU; // 0 at crown, 1 at waterline
    const isSlotBench = rock.shape === 'slot_bench';
    rFrac = Math.pow(Math.sin(t * Math.PI * 0.5), isSlotBench ? 0.62 : 0.70);
    // Soften right_sub's dome/pointed tip into a broad weathered multi-stepped shoulder
    const crownProfile = isSlotBench
      ? Math.pow(Math.cos(t * Math.PI * 0.5), 0.56) *
        (0.92 + 0.08 * Math.cos(t * Math.PI * 2.0 - 0.6))
      : Math.pow(Math.cos(t * Math.PI * 0.5), 0.76);
    // Crisp craggy top ridge & terrace step modulation
    const ridgeNoise =
      ridge *
      smoothstepCPU(0.04, 0.42, t) *
      (1.0 - smoothstepCPU(0.66, 1.0, t));
    // Distinct flat-ish lower intertidal step on right_sub around t=0.45..0.88
    const benchProfile = isSlotBench
      ? smoothstepCPU(0.24, 0.52, t) * (1.0 - 0.25 * smoothstepCPU(0.82, 1.0, t))
      : smoothstepCPU(0.15, 0.85, t);
    rawY =
      crownProfile * rock.crownY +
      ridgeNoise * rock.crownY -
      benchDrop * benchProfile;
  } else {
    // Below waterline: progressive outward flare into broad submerged basalt footing!
    const t = (u - waterU) / (1.0 - waterU); // 0 at waterline, 1 at seabed skirt
    rFrac = 1.0 + 0.48 * smoothstepCPU(0.0, 1.0, t);
    // Estimate local seabed at the flared bottom footprint so rings step cleanly down
    const approxLx = baseX * rFrac;
    const approxLz = baseZ * rFrac;
    const wx = rock.x + approxLx;
    const wz = rock.z + approxLz;
    const bedY = Math.min(
      getSeabedHeightCPU(wx, wz),
      getBeachMeshHeightCPU(wx, wz, beachCache)
    );
    const targetBottomY = bedY - 0.42;
    // Match the last exposed bench exactly, avoiding an inverted lip at u=waterU.
    rawY = THREE.MathUtils.lerp(-benchDrop * (rock.shape === 'slot_bench' ? 0.75 : 1), targetBottomY, Math.pow(t, 0.88));
  }

  let lx = baseX * rFrac;
  let lz = baseZ * rFrac;
  let ly = rawY;

  // V4.2.1 Rock Sculpting (Section 5.2):
  // 1) Depth-varying diagonal fault fissure across right_main crown & upper flank so crown is never flat!
  let fissureAO = 0.0;
  if (rock.shape === 'fault_crown' && u < 0.76) {
    const strikePos = lx * 0.78 + lz * 0.62 - 0.08;
    const alongStrike = -lx * 0.62 + lz * 0.78;
    // Slight geological meander along the fault strike
    const curvedDist = strikePos + Math.sin(alongStrike * 2.4 + 0.5) * 0.075;
    const fissureWidth = 0.14 + 0.06 * smoothstepCPU(-0.6, 0.8, -alongStrike);
    const fissureMask = Math.exp(-Math.pow(curvedDist / fissureWidth, 2));
    // Depth varies along strike (deepest near seaward-left notch, tapering across crown shoulder)
    const depthProfile =
      (0.55 + 0.45 * smoothstepCPU(-0.8, 0.65, -alongStrike)) *
      (1.0 - smoothstepCPU(0.58, 0.76, u));
    const cutDepth = fissureMask * depthProfile;
    ly -= cutDepth * 0.19;
    // Asymmetric stepped fault throw: shoreward-right block sits slightly higher than seaward-left block
    const faultThrow = smoothstepCPU(-0.18, 0.22, curvedDist) - 0.5;
    ly += faultThrow * 0.085 * (1.0 - smoothstepCPU(0.45, 0.72, u));
    // Slight inward flank pinch where the fault exits near waterline
    const pinch = cutDepth * 0.065 * smoothstepCPU(0.18, 0.55, u);
    lx -= dirX * pinch;
    lz -= dirZ * pinch;
    fissureAO = Math.min(1.0, cutDepth * 1.15);
  } else if (rock.shape === 'slot_bench' && u < 0.72) {
    // 2) Crisp stepped crown cleft on right_sub breaking up any smooth dome silhouette
    const cleftCoord = lx * 0.64 - lz * 0.77 + 0.06;
    const cleftMask = Math.exp(-Math.pow(cleftCoord / 0.15, 2)) * (1.0 - smoothstepCPU(0.48, 0.72, u));
    ly -= cleftMask * 0.095;
    fissureAO = Math.min(1.0, cleftMask * 0.85);
  }

  // Apply crisp tilted geological bedding strata ledges (8-26 deg)
  const tiltRad = THREE.MathUtils.degToRad(rock.strataTiltDeg);
  const azRad = THREE.MathUtils.degToRad(rock.strataAzimuthDeg);
  const strataAxis =
    ly * Math.cos(tiltRad) +
    (lx * Math.cos(azRad) + lz * Math.sin(azRad)) * Math.sin(tiltRad);
  // Stepped terrace wave (fundamental + 2nd harmonic asymmetry creates real sedimentary/basalt ledges)
  const strataPhase = strataAxis * 12.2 + s;
  const strataWave =
    (Math.sin(strataPhase) + 0.34 * Math.sin(2.0 * strataPhase - 0.5)) * 0.064 +
    Math.sin(strataAxis * 25.0 - s * 1.4) * 0.022;

  // Crisp strata ledges on flanks & upper shoulders (fade out near poles & deep bottom skirt)
  const flankMask = smoothstepCPU(0.05, 0.18, u) * (1.0 - smoothstepCPU(0.84, 0.98, u));
  const shelfScale = 1.0 + strataWave * flankMask;
  lx *= shelfScale;
  lz *= shelfScale;
  // Subtle vertical step accent on exposed crown shoulders
  if (u <= waterU) {
    ly += Math.sin(strataPhase) * 0.018 * flankMask * (1.0 - u / waterU);
  }

  // Apply crisp planar geological cleavage cuts above the deep base
  let cleavageAO = 0.0;
  const cutWeight = 1.0 - smoothstepCPU(0.68, 0.94, u);
  if (cutWeight > 0.001) {
    for (let pi = 0; pi < planes.length; pi++) {
      const pl = planes[pi];
      // Preserve right_main's fault fissure relief on the primary upper plane
      const planeStrength =
        rock.shape === 'fault_crown' && pi === 0 ? 0.68 : 0.92;
      const signed = lx * pl.nx + ly * pl.ny + lz * pl.nz - pl.dist;
      if (signed > -pl.sharpness) {
        // Sharp C1 ramp pushing protruding points onto the angled fault plane
        const excess =
          signed > 0
            ? signed + 0.25 * pl.sharpness * Math.exp(-signed / pl.sharpness)
            : 0.25 * pl.sharpness * Math.exp(signed / pl.sharpness);
        const push = Math.max(0, excess - 0.25 * pl.sharpness) * cutWeight;
        lx -= pl.nx * push * planeStrength;
        ly -= pl.ny * push * planeStrength;
        lz -= pl.nz * push * planeStrength;
        cleavageAO = Math.max(cleavageAO, Math.min(1, push * 2.5));
      }
    }
  }

  // Cross joints split the shoulder into unequal blocks. Cut after plane
  // clipping so the groove crosses both the crown and the exposed fault face.
  const strike = azRad + 0.67;
  const across = (lx * Math.cos(strike) + lz * Math.sin(strike)) / rock.radius;
  const along = (lz * Math.cos(strike) - lx * Math.sin(strike)) / rock.radius;
  const offset = across + 0.16 * ly + 0.029 * Math.sin(7 * along + s);
  const seam = 1 - smoothstepCPU(0.012, 0.105, Math.abs(offset - 0.28));
  const split = 1 - smoothstepCPU(0.015, 0.075, Math.abs(offset + 0.43 - 0.12 * along));
  const groove = (seam + 0.60 * split) * flankMask * smoothstepCPU(-0.85, 0.24, along);
  ly -= rock.crownY * groove * 0.22;
  const recession = 0.055 * groove * smoothstepCPU(0.15, 0.42, u);
  lx -= dirX * recession;
  lz -= dirZ * recession;
  fissureAO = Math.max(fissureAO, groove);

  // Enforce strict seabed anchoring on the bottom skirt (u >= 0.95)
  if (u >= 0.95) {
    const wx = rock.x + lx;
    const wz = rock.z + lz;
    const bedY = Math.min(
      getSeabedHeightCPU(wx, wz),
      getBeachMeshHeightCPU(wx, wz, beachCache)
    );
    const minAnchorY = bedY - 0.42;
    const anchorBlend = smoothstepCPU(0.95, 1.0, u);
    ly = THREE.MathUtils.lerp(ly, Math.min(ly, minAnchorY), anchorBlend);
  }

  const cavity = THREE.MathUtils.clamp(
    1.0 -
      notchCut * 1.15 -
      fissureAO * 0.42 -
      Math.max(0, -strataWave) * 3.8 * flankMask -
      cleavageAO * 0.14 -
      smoothstepCPU(0.55, 0.95, u) * 0.24,
    0.22,
    1.0
  );

  return { lx, ly, lz, cavity };
}

function getRockTessellation(tier: QualityTier): {
  rings: number;
  sectors: number;
} {
  if (tier === 'high') return { rings: 38, sectors: 72 }; // ~5,328 tris/rock -> ~21.3k total
  if (tier === 'medium') return { rings: 26, sectors: 52 }; // ~2,600 tris/rock -> ~10.4k total
  return { rings: 18, sectors: 36 }; // ~1,224 tris/rock -> ~4.9k total
}

/**
 * Builds one strictly closed, watertight 2-manifold coastal rock mesh with flared submerged
 * footing anchored >= 0.40 m below both analytical seabed and interpolated beach mesh.
 */
export function buildSingleRockMesh(
  rock: CoastalRockDef,
  tier: QualityTier = 'high'
): RockWorldMeshData {
  const { rings, sectors } = getRockTessellation(tier);
  const planes = buildCleavagePlanes(rock);
  const beachCache = createBeachHeightCache();
  const profiles = Array.from({ length: sectors }, (_, s) =>
    buildRockSector(rock, (s / sectors) * Math.PI * 2)
  );

  // Vertex layout:
  // [0] = top crown center pole
  // [1 .. rings * sectors] = ring r in [1..rings], sector s in [0..sectors-1]
  // [1 + rings * sectors] = bottom cap center pole
  const vertCount = 2 + rings * sectors;
  const localPos = new Float32Array(vertCount * 3);
  const worldPos = new Float32Array(vertCount * 3);
  const cavityAO = new Float32Array(vertCount);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const setVert = (idx: number, lx: number, ly: number, lz: number, ao: number) => {
    localPos[idx * 3 + 0] = lx;
    localPos[idx * 3 + 1] = ly;
    localPos[idx * 3 + 2] = lz;

    const wx = rock.x + lx;
    const wy = ly;
    const wz = rock.z + lz;
    worldPos[idx * 3 + 0] = wx;
    worldPos[idx * 3 + 1] = wy;
    worldPos[idx * 3 + 2] = wz;
    cavityAO[idx] = ao;

    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz;
    if (wz > maxZ) maxZ = wz;
  };

  // Top pole: average of tiny ring near u = 0.015 for clean continuous crown height
  let topY = 0;
  let topX = 0;
  let topZ = 0;
  let topAO = 0;
  for (let s = 0; s < sectors; s++) {
    const p = evaluateRockProfile(rock, profiles[s], 0.015, planes, beachCache);
    topX += p.lx;
    topY += p.ly;
    topZ += p.lz;
    topAO += p.cavity;
  }
  setVert(0, topX / sectors, topY / sectors + 0.012, topZ / sectors, topAO / sectors);

  // Intermediate + bottom rings (r = 1 .. rings)
  let minBottomY = Infinity;
  for (let r = 1; r <= rings; r++) {
    // Concentrate extra rings around waterline (u ~ 0.45..0.72) for crisp silhouette & notch resolution
    const uRaw = r / rings;
    const u =
      uRaw < 0.58
        ? 0.02 + (uRaw / 0.58) * 0.56
        : 0.58 + ((uRaw - 0.58) / 0.42) * 0.42;

    for (let s = 0; s < sectors; s++) {
      const p = evaluateRockProfile(rock, profiles[s], u, planes, beachCache);
      const idx = 1 + (r - 1) * sectors + s;
      setVert(idx, p.lx, p.ly, p.lz, p.cavity);
      if (r === rings && p.ly < minBottomY) {
        minBottomY = p.ly;
      }
    }
  }

  // Bottom cap center pole strictly below all bottom ring vertices & local seabed
  const centerBedY = Math.min(
    getSeabedHeightCPU(rock.x, rock.z),
    getBeachMeshHeightCPU(rock.x, rock.z, beachCache)
  );
  const bottomCenterY = Math.min(minBottomY - 0.08, centerBedY - 0.50);
  const bottomCenterIdx = vertCount - 1;
  setVert(bottomCenterIdx, 0, bottomCenterY, 0, 0.35);

  // Build outward-facing CCW triangle indices (strictly watertight 2-manifold)
  const triCount = sectors * 2 + (rings - 1) * sectors * 2;
  const indices = new Uint32Array(triCount * 3);
  let ptr = 0;

  // 1. Top cap fan: ring 1 runs CCW in XZ (theta increasing from +X toward +Z means +X x +Z = -Y,
  //    so looking from +Y down, increasing theta goes CLOCKWISE! Therefore outward +Y normal uses (0, next, curr).)
  for (let s = 0; s < sectors; s++) {
    const curr = 1 + s;
    const next = 1 + ((s + 1) % sectors);
    indices[ptr++] = 0;
    indices[ptr++] = next;
    indices[ptr++] = curr;
  }

  // 2. Ring quads (r = 1 .. rings - 1)
  for (let r = 0; r < rings - 1; r++) {
    const rowA = 1 + r * sectors;
    const rowB = 1 + (r + 1) * sectors;
    for (let s = 0; s < sectors; s++) {
      const sNext = (s + 1) % sectors;
      const a0 = rowA + s;
      const a1 = rowA + sNext;
      const b0 = rowB + s;
      const b1 = rowB + sNext;

      // Outward-facing CCW triangles
      indices[ptr++] = a0;
      indices[ptr++] = a1;
      indices[ptr++] = b0;

      indices[ptr++] = a1;
      indices[ptr++] = b1;
      indices[ptr++] = b0;
    }
  }

  // 3. Bottom cap fan (outward normal points -Y)
  const lastRow = 1 + (rings - 1) * sectors;
  for (let s = 0; s < sectors; s++) {
    const curr = lastRow + s;
    const next = lastRow + ((s + 1) % sectors);
    indices[ptr++] = bottomCenterIdx;
    indices[ptr++] = curr;
    indices[ptr++] = next;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(localPos, 3));
  // Re-evaluate bedding on the final clipped vertex, in each rock's own frame.
  const dip = THREE.MathUtils.degToRad(rock.strataTiltDeg);
  const azimuth = THREE.MathUtils.degToRad(rock.strataAzimuthDeg);
  const bedding = new Float32Array(localPos.length / 3);
  for (let i = 0; i < bedding.length; i++) {
    const axis = localPos[i*3+1] * Math.cos(dip) + Math.sin(dip) *
      (localPos[i*3] * Math.cos(azimuth) + localPos[i*3+2] * Math.sin(azimuth));
    bedding[i] = (axis * 12.2 + rock.seed * 0.0173) / (2 * Math.PI);
  }
  geometry.setAttribute('aBedding', new THREE.BufferAttribute(bedding, 1));
  geometry.setAttribute('aCavityAO', new THREE.BufferAttribute(cavityAO, 1));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  return {
    rock,
    worldPositions: worldPos,
    indices,
    geometry,
    bounds: { minX, maxX, minY, maxY, minZ, maxZ },
    bottomRingStart: lastRow,
    bottomRingCount: sectors,
    bottomCenterIndex: bottomCenterIdx,
  };
}

export function buildAllCoastalRockMeshes(
  tier: QualityTier = 'high'
): RockWorldMeshData[] {
  return COASTAL_ROCKS.map((r) => buildSingleRockMesh(r, tier));
}

/**
 * Verifies every undirected edge in a closed rock mesh is shared by exactly 2 triangles.
 */
export function verifyWatertightManifold(indices: Uint32Array): {
  boundaryEdges: number;
  nonManifoldEdges: number;
} {
  const edgeCounts = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = `${lo}_${hi}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) boundaryEdges++;
    else if (count !== 2) nonManifoldEdges++;
  }
  return { boundaryEdges, nonManifoldEdges };
}

/**
 * Audits all bottom ring vertices, bottom cap, and bottom edge midpoints against BOTH
 * analytical seabed and triangle-interpolated beach mesh (Section 05 acceptance >= 0.15 m).
 */
export function auditRockAnchoring(
  meshes: RockWorldMeshData[],
  requiredEmbedMeters = 0.15
): RockAnchoringAudit[] {
  return meshes.map((m) => {
    const topo = verifyWatertightManifold(m.indices);
    const pos = m.worldPositions;
    let minEmbedAnalytic = Infinity;
    let minEmbedBeach = Infinity;
    let minMidpointEmbed = Infinity;

    const checkPoint = (x: number, y: number, z: number) => {
      const eA = getSeabedHeightCPU(x, z) - y;
      const eB = getBeachMeshHeightCPU(x, z) - y;
      if (eA < minEmbedAnalytic) minEmbedAnalytic = eA;
      if (eB < minEmbedBeach) minEmbedBeach = eB;
      return Math.min(eA, eB);
    };

    // Check every bottom ring vertex
    for (let s = 0; s < m.bottomRingCount; s++) {
      const i0 = m.bottomRingStart + s;
      const i1 = m.bottomRingStart + ((s + 1) % m.bottomRingCount);
      const x0 = pos[i0 * 3];
      const y0 = pos[i0 * 3 + 1];
      const z0 = pos[i0 * 3 + 2];
      checkPoint(x0, y0, z0);

      // Edge midpoint along bottom ring
      const x1 = pos[i1 * 3];
      const y1 = pos[i1 * 3 + 1];
      const z1 = pos[i1 * 3 + 2];
      const midE = checkPoint((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
      if (midE < minMidpointEmbed) minMidpointEmbed = midE;

      // Radial edge midpoint to bottom cap center
      const ic = m.bottomCenterIndex;
      const xc = pos[ic * 3];
      const yc = pos[ic * 3 + 1];
      const zc = pos[ic * 3 + 2];
      const radMidE = checkPoint(
        (x0 + xc) * 0.5,
        (y0 + yc) * 0.5,
        (z0 + zc) * 0.5
      );
      if (radMidE < minMidpointEmbed) minMidpointEmbed = radMidE;
    }

    // Check bottom cap center vertex itself
    const ic = m.bottomCenterIndex;
    checkPoint(pos[ic * 3], pos[ic * 3 + 1], pos[ic * 3 + 2]);

    const passed =
      topo.boundaryEdges === 0 &&
      topo.nonManifoldEdges === 0 &&
      minEmbedAnalytic >= requiredEmbedMeters &&
      minEmbedBeach >= requiredEmbedMeters &&
      minMidpointEmbed >= requiredEmbedMeters;

    return {
      id: m.rock.id,
      triangleCount: m.indices.length / 3,
      vertexCount: m.worldPositions.length / 3,
      boundaryEdges: topo.boundaryEdges,
      nonManifoldEdges: topo.nonManifoldEdges,
      minY: Number(m.bounds.minY.toFixed(3)),
      maxY: Number(m.bounds.maxY.toFixed(3)),
      minBottomEmbedVsAnalytic: Number(minEmbedAnalytic.toFixed(3)),
      minBottomEmbedVsBeachMesh: Number(minEmbedBeach.toFixed(3)),
      minEdgeMidpointEmbed: Number(minMidpointEmbed.toFixed(3)),
      passed,
    };
  });
}
