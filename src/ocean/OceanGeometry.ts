import * as THREE from 'three';

/**
 * Generates a Camera-Centered Radial-Logarithmic LOD Ocean Mesh.
 * - Ultra-high vertex density in the foreground (0..50m) for crisp wave silhouettes,
 *   shoreline swash, and shallow refraction.
 * - Smooth logarithmic spacing extending out to 3600m horizon with zero visible edge.
 * - Denser angular distribution across the forward viewing frustum (-Z).
 */
export function createOceanGeometry(
  radialSegments: number,
  angularSegments: number,
  centerZ = 10.0,
  maxRadius = 3600.0
): THREE.BufferGeometry {
  const rCount = radialSegments + 1;
  const aCount = angularSegments + 1;
  const vertCount = rCount * aCount;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  let vIdx = 0;
  let uvIdx = 0;

  for (let ri = 0; ri < rCount; ri++) {
    const u = ri / radialSegments;
    // Hybrid linear + smooth power spacing: ~10cm near shore, denser 5-60m storm wave walls, smooth out to 3600m horizon
    const radius = maxRadius * (0.0042 * u + 0.9958 * Math.pow(u, 3.18));

    for (let ai = 0; ai < aCount; ai++) {
      // Normalized [-1, 1] angle parameter centered on forward ocean (-Z)
      const v = (ai / angularSegments) * 2.0 - 1.0;
      // Warp angular density so forward frustum (-55 deg .. +55 deg) has ~2.1x finer triangles
      const theta = Math.PI * (0.46 * v + 0.54 * v * v * v);

      const x = Math.sin(theta) * radius;
      const z = centerZ - Math.cos(theta) * radius;

      positions[vIdx++] = x;
      positions[vIdx++] = 0.0;
      positions[vIdx++] = z;

      uvs[uvIdx++] = ai / angularSegments;
      uvs[uvIdx++] = u;
    }
  }

  const quadCount = radialSegments * angularSegments;
  const indices = new Uint32Array(quadCount * 6);
  let iIdx = 0;

  for (let ri = 0; ri < radialSegments; ri++) {
    const row0 = ri * aCount;
    const row1 = (ri + 1) * aCount;
    for (let ai = 0; ai < angularSegments; ai++) {
      const a = row0 + ai;
      const b = row0 + ai + 1;
      const c = row1 + ai;
      const d = row1 + ai + 1;

      // Counter-clockwise winding facing +Y up (since +ai is +X and +ri is -Z: AB x AC = +Y)
      indices[iIdx++] = a;
      indices[iIdx++] = b;
      indices[iIdx++] = c;

      indices[iIdx++] = b;
      indices[iIdx++] = d;
      indices[iIdx++] = c;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  // Large bounding sphere prevents accidental frustum culling during camera parallax
  geometry.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(0, 0, centerZ),
    maxRadius + 50
  );

  return geometry;
}
