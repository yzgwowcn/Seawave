import * as THREE from 'three';
import { COAST_BOUNDS } from './CoastLayout';
import { RockWorldMeshData } from './RockGeometry';

export interface RockSdfConfig {
  gridX: number;
  gridZ: number;
  slices: number;
  maxDist: number;
  yMin: number;
  yBandLo: number;
  yBandHi: number;
  yMax: number;
}

export interface ContourCandidatePoint {
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  rockIndex: number;
}

export interface SdfAccuracyReport {
  gridX: number;
  gridZ: number;
  slices: number;
  cellSizeX: number;
  cellSizeZ: number;
  testedSamples: number;
  p50ErrorCells: number;
  p95ErrorCells: number;
  maxErrorCells: number;
  maxErrorMeters: number;
  worstPoint: { x: number; y: number; z: number; rockId: string } | null;
  passed: boolean;
}

interface Seg2D {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  rockIndex: number;
}

export function getSdfConfigForTier(tier: 'high' | 'medium' | 'low'): RockSdfConfig {
  if (tier === 'high') {
    return {
      gridX: 480,
      gridZ: 320,
      slices: 32,
      maxDist: 1.5,
      yMin: -2.2,
      yBandLo: -0.6,
      yBandHi: 0.8,
      yMax: 0.96,
    };
  }
  if (tier === 'medium') {
    return {
      gridX: 240,
      gridZ: 160,
      slices: 20,
      maxDist: 1.5,
      yMin: -2.2,
      yBandLo: -0.6,
      yBandHi: 0.8,
      yMax: 0.96,
    };
  }
  return {
    gridX: 120,
    gridZ: 80,
    slices: 12,
    maxDist: 1.5,
    yMin: -2.2,
    yBandLo: -0.6,
    yBandHi: 0.8,
    yMax: 0.96,
  };
}

/**
 * Computes piecewise-uniform slice indices so ~62% of vertical slices concentrate
 * densely across the waterline/splash band [-0.6m, +0.8m].
 */
export function getSliceBandIndices(slices: number): {
  bandIdxLo: number;
  bandIdxHi: number;
} {
  if (slices >= 32) return { bandIdxLo: 7, bandIdxHi: 27 };
  if (slices >= 20) return { bandIdxLo: 4, bandIdxHi: 16 };
  return { bandIdxLo: 2, bandIdxHi: 9 };
}

export function buildLayerHeights(cfg: RockSdfConfig): Float32Array {
  const heights = new Float32Array(cfg.slices);
  const { bandIdxLo, bandIdxHi } = getSliceBandIndices(cfg.slices);
  const lastIdx = cfg.slices - 1;

  for (let k = 0; k < cfg.slices; k++) {
    if (k <= bandIdxLo) {
      const t = k / Math.max(1, bandIdxLo);
      heights[k] = cfg.yMin + t * (cfg.yBandLo - cfg.yMin);
    } else if (k <= bandIdxHi) {
      const t = (k - bandIdxLo) / Math.max(1, bandIdxHi - bandIdxLo);
      heights[k] = cfg.yBandLo + t * (cfg.yBandHi - cfg.yBandLo);
    } else {
      const t = (k - bandIdxHi) / Math.max(1, lastIdx - bandIdxHi);
      heights[k] = cfg.yBandHi + t * (cfg.yMax - cfg.yBandHi);
    }
  }
  return heights;
}

export function worldYToSliceFloat(y: number, cfg: RockSdfConfig): number {
  const { bandIdxLo, bandIdxHi } = getSliceBandIndices(cfg.slices);
  const lastIdx = cfg.slices - 1;
  if (y <= cfg.yMin) return 0;
  if (y >= cfg.yMax) return lastIdx;
  if (y <= cfg.yBandLo) {
    return ((y - cfg.yMin) / (cfg.yBandLo - cfg.yMin)) * bandIdxLo;
  }
  if (y <= cfg.yBandHi) {
    return (
      bandIdxLo +
      ((y - cfg.yBandLo) / (cfg.yBandHi - cfg.yBandLo)) *
        (bandIdxHi - bandIdxLo)
    );
  }
  return (
    bandIdxHi +
    ((y - cfg.yBandHi) / (cfg.yMax - cfg.yBandHi)) * (lastIdx - bandIdxHi)
  );
}

/**
 * Slices closed rock meshes at horizontal plane Y using strict half-open edge intersections
 * so planes passing directly through vertices produce zero duplicate or missing crossings.
 */
export function sliceMeshesAtHeight(
  meshes: RockWorldMeshData[],
  y: number
): Seg2D[] {
  const segments: Seg2D[] = [];

  for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
    const m = meshes[mIdx];
    if (y < m.bounds.minY || y > m.bounds.maxY) continue;
    const pos = m.worldPositions;
    const idx = m.indices;

    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3;
      const i1 = idx[t + 1] * 3;
      const i2 = idx[t + 2] * 3;

      const y0 = pos[i0 + 1];
      const y1 = pos[i1 + 1];
      const y2 = pos[i2 + 1];

      const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2;
      const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
      if (y < minY || y >= maxY) continue;

      let hitCount = 0;
      let hx0 = 0;
      let hz0 = 0;
      let hx1 = 0;
      let hz1 = 0;

      // Edge 0-1
      if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
        const a = (y - y0) / (y1 - y0);
        hx0 = pos[i0] + a * (pos[i1] - pos[i0]);
        hz0 = pos[i0 + 2] + a * (pos[i1 + 2] - pos[i0 + 2]);
        hitCount++;
      }
      // Edge 1-2
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
        const a = (y - y1) / (y2 - y1);
        const px = pos[i1] + a * (pos[i2] - pos[i1]);
        const pz = pos[i1 + 2] + a * (pos[i2 + 2] - pos[i1 + 2]);
        if (hitCount === 0) {
          hx0 = px;
          hz0 = pz;
        } else {
          hx1 = px;
          hz1 = pz;
        }
        hitCount++;
      }
      // Edge 2-0
      if (hitCount < 2 && ((y2 <= y && y0 > y) || (y0 <= y && y2 > y))) {
        const a = (y - y2) / (y0 - y2);
        const px = pos[i2] + a * (pos[i0] - pos[i2]);
        const pz = pos[i2 + 2] + a * (pos[i0 + 2] - pos[i2 + 2]);
        if (hitCount === 0) {
          hx0 = px;
          hz0 = pz;
        } else {
          hx1 = px;
          hz1 = pz;
        }
        hitCount++;
      }

      if (hitCount === 2) {
        const dx = hx1 - hx0;
        const dz = hz1 - hz0;
        if (dx * dx + dz * dz > 1e-10) {
          segments.push({ ax: hx0, az: hz0, bx: hx1, bz: hz1, rockIndex: mIdx });
        }
      }
    }
  }

  return segments;
}

function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  let t = 0;
  if (lenSq > 1e-12) {
    t = ((px - ax) * vx + (pz - az) * vz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const cx = ax + t * vx - px;
  const cz = az + t * vz - pz;
  return cx * cx + cz * cz;
}

/**
 * Exact O(N) 1D squared Euclidean Distance Transform (Felzenszwalb & Huttenlocher).
 */
function edt1d(
  f: Float32Array,
  n: number,
  out: Float32Array,
  v: Int32Array,
  z: Float32Array,
  scaleSq: number
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -1e20;
  z[1] = 1e20;

  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q * scaleSq) - (f[v[k]] + v[k] * v[k] * scaleSq)) /
      (2 * scaleSq * (q - v[k]));
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q * scaleSq) - (f[v[k]] + v[k] * v[k] * scaleSq)) /
        (2 * scaleSq * (q - v[k]));
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e20;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const d = q - v[k];
    out[q] = d * d * scaleSq + f[v[k]];
  }
}

/**
 * Distance to the opposite mask value. A horizontal run needs only the two
 * pixels flanking it. The vertical EDT then handles the general (weighted)
 * case. Beyond maxDist + half a cell the final R8 value always saturates.
 */
function createMaskTransform(nx: number, nz: number, dx: number, dz: number, reach: number) {
  const dxSq = dx * dx;
  const dzSq = dz * dz;
  const padX = Math.ceil(reach / dx);
  const padZ = Math.ceil(reach / dz);
  const horizontal = new Float32Array(nx * nz);
  const first = new Int32Array(nx);
  const last = new Int32Array(nx);
  const f = new Float32Array(nz);
  const out = new Float32Array(nz);
  const v = new Int32Array(nz);
  const z = new Float32Array(nz + 1);
  const INF = 1e9;

  return (mask: Uint8Array, distSq: Float32Array) => {
    first.fill(nz);
    last.fill(-1);
    horizontal.fill(INF);
    distSq.fill(INF);

    for (let iz = 0; iz < nz; iz++) {
      const row = iz * nx;
      let start = 0;
      while (start < nx) {
        const inside = mask[row + start] === 1;
        let end = start + 1;
        while (end < nx && mask[row + end] === mask[row + start]) end++;

        // Leave open-water rows and the middle of wide gaps at infinity.
        if (!inside && start === 0 && end === nx) break;
        for (let ix = start; ix < end; ix++) {
          const left = start > 0 ? ix - start + 1 : Infinity;
          const right = end < nx ? end - ix : Infinity;
          const d = Math.min(left, right);
          if (!inside && d > padX) continue;
          horizontal[row + ix] = Number.isFinite(d) ? d * d * dxSq : INF;
          first[ix] = Math.min(first[ix], iz);
          last[ix] = iz;
        }
        start = end;
      }
    }

    for (let ix = 0; ix < nx; ix++) {
      if (last[ix] < 0) continue;
      const lo = Math.max(0, first[ix] - padZ);
      const hi = Math.min(nz - 1, last[ix] + padZ);
      let rockStart = nz;
      let rockEnd = -1;
      for (let iz = lo; iz <= hi; iz++) {
        const i = iz * nx + ix;
        if (mask[i]) {
          f[iz - lo] = 0;
          rockStart = Math.min(rockStart, iz);
          rockEnd = iz;
        } else {
          f[iz - lo] = horizontal[i];
        }
      }
      edt1d(f, hi - lo + 1, out, v, z, dzSq);
      for (let iz = lo; iz <= hi; iz++) {
        distSq[iz * nx + ix] = out[iz - lo];
      }

      // Only rock pixels need distance to water. One extra row on either
      // side is sufficient because its water seed has zero horizontal cost.
      if (rockEnd < 0) continue;
      const a = Math.max(0, rockStart - 1);
      const b = Math.min(nz - 1, rockEnd + 1);
      for (let iz = a; iz <= b; iz++) {
        const i = iz * nx + ix;
        f[iz - a] = mask[i] ? horizontal[i] : 0;
      }
      edt1d(f, b - a + 1, out, v, z, dzSq);
      for (let iz = rockStart; iz <= rockEnd; iz++) {
        const i = iz * nx + ix;
        if (mask[i]) distSq[i] = out[iz - a];
      }
    }
  };
}

/**
 * Baked 3D horizontal cross-section Signed Distance Field of the final closed coastal rock meshes.
 * - Positive outside rocks, negative inside rocks, zero on exact mesh cross-section contour.
 * - Stored as an R8 atlas (no sRGB, no mipmaps, ClampToEdgeWrapping).
 * - Provides exact CPU query & contour candidate points for RockSplash & verification tests.
 */
export class RockDistanceField {
  public readonly config: RockSdfConfig;
  public readonly layerHeights: Float32Array;
  public readonly dataR8: Uint8Array;
  public readonly atlasDataR8: Uint8Array;
  public readonly atlasCols: number;
  public readonly atlasRows: number;
  public readonly texture: THREE.DataTexture;
  public readonly contourCandidates: ContourCandidatePoint[];
  public readonly bandIdxLo: number;
  public readonly bandIdxHi: number;
  public readonly byteLength: number;

  constructor(meshes: RockWorldMeshData[], config: RockSdfConfig) {
    this.config = { ...config };
    this.layerHeights = buildLayerHeights(this.config);
    const bands = getSliceBandIndices(this.config.slices);
    this.bandIdxLo = bands.bandIdxLo;
    this.bandIdxHi = bands.bandIdxHi;

    const { gridX: nx, gridZ: nz, slices, maxDist } = this.config;
    const sliceSize = nx * nz;
    this.dataR8 = new Uint8Array(sliceSize * slices);
    this.atlasCols = slices >= 32 ? 8 : slices >= 20 ? 5 : 4;
    this.atlasRows = Math.ceil(slices / this.atlasCols);
    this.atlasDataR8 = new Uint8Array(
      this.atlasCols * nx * this.atlasRows * nz
    );
    this.byteLength = this.atlasDataR8.byteLength;
    this.contourCandidates = [];

    const dx = COAST_BOUNDS.sizeX / nx;
    const dz = COAST_BOUNDS.sizeZ / nz;

    // Reuse scratch buffers across slices.
    const inside = new Uint8Array(sliceSize);
    const halfCell = 0.5 * Math.min(dx, dz);
    const reach = maxDist + halfCell;
    const transform = createMaskTransform(nx, nz, dx, dz, reach);
    const distSq = new Float32Array(sliceSize);
    const exactBandSq = new Float32Array(sliceSize);
    const rowCrossings = Array.from({ length: nz }, (): number[] => []);

    const invMaxDist = 1.0 / maxDist;
    const padCells = 3;

    for (let k = 0; k < slices; k++) {
      const y = this.layerHeights[k];
      const segs = sliceMeshesAtHeight(meshes, y);
      const sliceOffset = k * sliceSize;

      if (segs.length === 0) {
        this.dataR8.fill(255, sliceOffset, sliceOffset + sliceSize);
        continue;
      }

      // 1. Exact even-odd scanline fill for the union of all closed rock slices at height y
      inside.fill(0);
      for (const row of rowCrossings) row.length = 0;
      for (const seg of segs) {
        const zMin = Math.min(seg.az, seg.bz);
        const zMax = Math.max(seg.az, seg.bz);
        const lo = Math.max(0, Math.floor((zMin - COAST_BOUNDS.minZ) / dz - 0.5));
        const hi = Math.min(nz - 1, Math.ceil((zMax - COAST_BOUNDS.minZ) / dz - 0.5));
        for (let iz = lo; iz <= hi; iz++) {
          const zWorld = COAST_BOUNDS.minZ + (iz + 0.5) * dz;
          if (zWorld < zMin || zWorld >= zMax) continue;
          const t = (zWorld - seg.az) / (seg.bz - seg.az);
          rowCrossings[iz].push(seg.ax + t * (seg.bx - seg.ax));
        }
      }
      for (let iz = 0; iz < nz; iz++) {
        const crossings = rowCrossings[iz];
        if (crossings.length < 2) continue;
        crossings.sort((a, b) => a - b);

        const rowOff = iz * nx;
        for (let c = 0; c + 1 < crossings.length; c += 2) {
          const xStart = crossings[c];
          const xEnd = crossings[c + 1];
          const ix0 = Math.max(
            0,
            Math.ceil((xStart - COAST_BOUNDS.minX) / dx - 0.5)
          );
          const ix1 = Math.min(
            nx - 1,
            Math.floor((xEnd - COAST_BOUNDS.minX) / dx - 0.5)
          );
          for (let ix = ix0; ix <= ix1; ix++) {
            inside[rowOff + ix] = 1;
          }
        }
      }

      // 2. Fast exact 2D Euclidean Distance Transform for interior and exterior
      transform(inside, distSq);

      // 3. Exact sub-texel point-to-segment refinement in a +/-3 cell narrow band around zero contour!
      exactBandSq.fill(1e9);
      for (let s = 0; s < segs.length; s++) {
        const seg = segs[s];
        const minSegX = Math.min(seg.ax, seg.bx);
        const maxSegX = Math.max(seg.ax, seg.bx);
        const minSegZ = Math.min(seg.az, seg.bz);
        const maxSegZ = Math.max(seg.az, seg.bz);

        const ix0 = Math.max(
          0,
          Math.floor((minSegX - COAST_BOUNDS.minX) / dx) - padCells
        );
        const ix1 = Math.min(
          nx - 1,
          Math.ceil((maxSegX - COAST_BOUNDS.minX) / dx) + padCells
        );
        const iz0 = Math.max(
          0,
          Math.floor((minSegZ - COAST_BOUNDS.minZ) / dz) - padCells
        );
        const iz1 = Math.min(
          nz - 1,
          Math.ceil((maxSegZ - COAST_BOUNDS.minZ) / dz) + padCells
        );

        for (let iz = iz0; iz <= iz1; iz++) {
          const pz = COAST_BOUNDS.minZ + (iz + 0.5) * dz;
          const rowOff = iz * nx;
          for (let ix = ix0; ix <= ix1; ix++) {
            const px = COAST_BOUNDS.minX + (ix + 0.5) * dx;
            const dSq = pointToSegmentDistSq(
              px,
              pz,
              seg.ax,
              seg.az,
              seg.bx,
              seg.bz
            );
            if (dSq < exactBandSq[rowOff + ix]) {
              exactBandSq[rowOff + ix] = dSq;
            }
          }
        }
      }

      // 4. Combine narrow-band exact distance with far-field EDT and encode to R8
      const narrowLimitSq = Math.pow(Math.min(dx, dz) * (padCells - 0.5), 2);
      for (let idx = 0; idx < sliceSize; idx++) {
        const isIn = inside[idx] === 1;
        const bandSq = exactBandSq[idx];
        if (!isIn && distSq[idx] >= reach * reach && bandSq >= maxDist * maxDist) {
          this.dataR8[sliceOffset + idx] = 255;
          continue;
        }
        let dist: number;
        if (bandSq < narrowLimitSq) {
          dist = Math.sqrt(bandSq);
        } else {
          // Subtract half-cell shift on EDT boundary approximation for smooth blend
          const rawSq = distSq[idx];
          dist = Math.max(0, Math.sqrt(rawSq) - halfCell);
          if (bandSq < 1e8) {
            dist = Math.min(dist, Math.sqrt(bandSq));
          }
        }
        const signedD = isIn ? -dist : dist;
        const norm = Math.max(
          0,
          Math.min(1, 0.5 + 0.5 * Math.max(-1, Math.min(1, signedD * invMaxDist)))
        );
        this.dataR8[sliceOffset + idx] = Math.round(norm * 255);
      }

      // 5. Extract evenly spaced contour candidates in active splash height band [-0.30, +0.58] m
      if (y >= -0.30 && y <= 0.58 && segs.length > 0) {
        const stride = Math.max(1, Math.floor(segs.length / 48));
        for (let s = 0; s < segs.length; s += stride) {
          const seg = segs[s];
          const mx = 0.5 * (seg.ax + seg.bx);
          const mz = 0.5 * (seg.az + seg.bz);
          // Compute outward normal from SDF gradient at this slice
          const tx = seg.bx - seg.ax;
          const tz = seg.bz - seg.az;
          const len = Math.hypot(tx, tz);
          if (len < 1e-4) continue;
          let nxOut = -tz / len;
          let nzOut = tx / len;
          // Ensure normal points toward positive (outside) SDF side
          const probeX = mx + nxOut * dx * 1.2;
          const probeZ = mz + nzOut * dz * 1.2;
          const pix = Math.max(
            0,
            Math.min(nx - 1, Math.floor((probeX - COAST_BOUNDS.minX) / dx))
          );
          const piz = Math.max(
            0,
            Math.min(nz - 1, Math.floor((probeZ - COAST_BOUNDS.minZ) / dz))
          );
          if (inside[piz * nx + pix] === 1) {
            nxOut = -nxOut;
            nzOut = -nzOut;
          }
          this.contourCandidates.push({
            x: mx,
            y,
            z: mz,
            nx: nxOut,
            nz: nzOut,
            rockIndex: seg.rockIndex,
          });
        }
      }
    }

    // Pack vertical slices into 2D R8 atlas (row-major by slice index, flipY=false)
    const atlasW = this.atlasCols * nx;
    const atlasH = this.atlasRows * nz;
    this.atlasDataR8.fill(255);
    for (let k = 0; k < slices; k++) {
      const col = k % this.atlasCols;
      const row = Math.floor(k / this.atlasCols);
      const srcBase = k * sliceSize;
      for (let iz = 0; iz < nz; iz++) {
        const dstOff = (row * nz + iz) * atlasW + col * nx;
        const srcOff = srcBase + iz * nx;
        this.atlasDataR8.set(
          this.dataR8.subarray(srcOff, srcOff + nx),
          dstOff
        );
      }
    }

    const tex = new THREE.DataTexture(
      this.atlasDataR8,
      atlasW,
      atlasH,
      THREE.RedFormat,
      THREE.UnsignedByteType
    );
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.flipY = false;
    tex.unpackAlignment = 1;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    this.texture = tex;
  }

  /**
   * Trilinear CPU query matching GPU `texture(uRockSdfTex, vec3(uv.x, uv.y, w))` identically.
   */
  public sampleDistanceCPU(x: number, y: number, z: number): number {
    const { gridX: nx, gridZ: nz, slices, maxDist } = this.config;
    const u = (x - COAST_BOUNDS.minX) / COAST_BOUNDS.sizeX;
    const v = (z - COAST_BOUNDS.minZ) / COAST_BOUNDS.sizeZ;
    if (u < 0 || u > 1 || v < 0 || v > 1) return maxDist;
    if (y >= this.config.yMax) return maxDist;

    const fx = Math.max(0, Math.min(nx - 1, u * nx - 0.5));
    const fz = Math.max(0, Math.min(nz - 1, v * nz - 0.5));
    const fk = Math.max(
      0,
      Math.min(slices - 1, worldYToSliceFloat(y, this.config))
    );

    const x0 = Math.floor(fx);
    const x1 = Math.min(nx - 1, x0 + 1);
    const tx = fx - x0;

    const z0 = Math.floor(fz);
    const z1 = Math.min(nz - 1, z0 + 1);
    const tz = fz - z0;

    const k0 = Math.floor(fk);
    const k1 = Math.min(slices - 1, k0 + 1);
    const tk = fk - k0;

    const sliceSize = nx * nz;
    const read = (ix: number, iz: number, ik: number) =>
      this.dataR8[ik * sliceSize + iz * nx + ix] / 255.0;

    const c000 = read(x0, z0, k0);
    const c100 = read(x1, z0, k0);
    const c010 = read(x0, z1, k0);
    const c110 = read(x1, z1, k0);
    const c001 = read(x0, z0, k1);
    const c101 = read(x1, z0, k1);
    const c011 = read(x0, z1, k1);
    const c111 = read(x1, z1, k1);

    const c00 = c000 + tx * (c100 - c000);
    const c10 = c010 + tx * (c110 - c010);
    const c01 = c001 + tx * (c101 - c001);
    const c11 = c011 + tx * (c111 - c011);

    const c0 = c00 + tz * (c10 - c00);
    const c1 = c01 + tz * (c11 - c01);
    const norm = c0 + tk * (c1 - c0);

    return (norm * 2.0 - 1.0) * maxDist;
  }

  public sampleGradientXZCPU(
    x: number,
    y: number,
    z: number
  ): { nx: number; nz: number; mag: number } {
    const eps = Math.max(
      COAST_BOUNDS.sizeX / this.config.gridX,
      COAST_BOUNDS.sizeZ / this.config.gridZ
    );
    const gx =
      (this.sampleDistanceCPU(x + eps, y, z) -
        this.sampleDistanceCPU(x - eps, y, z)) /
      (2 * eps);
    const gz =
      (this.sampleDistanceCPU(x, y, z + eps) -
        this.sampleDistanceCPU(x, y, z - eps)) /
      (2 * eps);
    const mag = Math.hypot(gx, gz);
    if (mag < 1e-4) return { nx: 0, nz: 0, mag: 0 };
    return { nx: gx / mag, nz: gz / mag, mag };
  }

  public dispose(): void {
    this.texture.dispose();
  }
}

/**
 * Independent verification of baked SDF zero-contour accuracy against exact mesh slices
 * across >= 5 heights per rock including mid-layer heights (Section 06.2: High P95 <= 1.5 cells).
 */
export function auditSdfAccuracy(
  meshes: RockWorldMeshData[],
  sdf: RockDistanceField,
  p95ThresholdCells = 1.5
): SdfAccuracyReport {
  const cellX = COAST_BOUNDS.sizeX / sdf.config.gridX;
  const cellZ = COAST_BOUNDS.sizeZ / sdf.config.gridZ;
  const cellH = Math.max(cellX, cellZ);

  const errorsCells: number[] = [];
  let maxErrMeters = 0;
  let worstPoint: SdfAccuracyReport['worstPoint'] = null;

  for (const m of meshes) {
    // 6 heights per rock spanning waterline, submerged footing, mid-flank, and just below crown,
    // deliberately picking values BETWEEN discrete slice planes!
    const topSafe = m.bounds.maxY - 0.04;
    const testHeights = [
      -0.46,
      -0.19,
      0.035,
      0.165,
      Math.min(0.31, topSafe * 0.65),
      Math.min(0.49, topSafe * 0.90),
    ];

    for (const y of testHeights) {
      if (y <= m.bounds.minY + 0.05 || y >= m.bounds.maxY - 0.02) continue;
      const segs = sliceMeshesAtHeight([m], y);
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        const mx = 0.5 * (seg.ax + seg.bx);
        const mz = 0.5 * (seg.az + seg.bz);
        const dSdf = sdf.sampleDistanceCPU(mx, y, mz);
        const absErr = Math.abs(dSdf);
        const errCells = absErr / cellH;
        errorsCells.push(errCells);
        if (absErr > maxErrMeters) {
          maxErrMeters = absErr;
          worstPoint = {
            x: Number(mx.toFixed(3)),
            y: Number(y.toFixed(3)),
            z: Number(mz.toFixed(3)),
            rockId: m.rock.id,
          };
        }
      }
    }
  }

  errorsCells.sort((a, b) => a - b);
  const n = errorsCells.length;
  const p50 = n > 0 ? errorsCells[Math.floor(n * 0.5)] : 0;
  const p95 = n > 0 ? errorsCells[Math.min(n - 1, Math.ceil(n * 0.95) - 1)] : 0;
  const maxCells = n > 0 ? errorsCells[n - 1] : 0;

  return {
    gridX: sdf.config.gridX,
    gridZ: sdf.config.gridZ,
    slices: sdf.config.slices,
    cellSizeX: Number(cellX.toFixed(4)),
    cellSizeZ: Number(cellZ.toFixed(4)),
    testedSamples: n,
    p50ErrorCells: Number(p50.toFixed(3)),
    p95ErrorCells: Number(p95.toFixed(3)),
    maxErrorCells: Number(maxCells.toFixed(3)),
    maxErrorMeters: Number(maxErrMeters.toFixed(4)),
    worstPoint,
    passed: n > 0 && p95 <= p95ThresholdCells,
  };
}
