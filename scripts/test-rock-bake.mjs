#!/usr/bin/env node
// Local CPU comparison against V4.2.1. Requires the baseline Git object and npm ci.
// Run with "node scripts/test-rock-bake.mjs" from a full checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = mkdtempSync(path.join(root, 'node_modules', '.rock-bake-'));
const baseline = '7c19599c827a205ff8696ac6bead98ba6b66c064';

async function loadVersion(name, resolveDir) {
  const outfile = path.join(tmp, name + '.mjs');
  await build({
    stdin: {
      contents: "export * from './RockGeometry'; export * from './RockDistanceField';",
      resolveDir,
    },
    bundle: true, platform: 'node', format: 'esm', external: ['three'], outfile,
  });
  return import(pathToFileURL(outfile).href);
}

function assertSameField(a, b) {
  assert.ok(Buffer.from(a.dataR8.buffer).equals(b.dataR8), 'SDF volume changed');
  assert.ok(Buffer.from(a.atlasDataR8.buffer).equals(b.atlasDataR8), 'SDF atlas changed');
  assert.deepEqual(a.contourCandidates, b.contourCandidates);
  a.dispose();
  b.dispose();
}

function run(mod, tier) {
  const config = mod.getSdfConfigForTier(tier);
  const start = performance.now();
  const meshes = mod.buildAllCoastalRockMeshes(tier);
  const middle = performance.now();
  const field = new mod.RockDistanceField(meshes, config);
  const end = performance.now();
  return { meshes, field, geometry: middle - start, sdf: end - middle, total: end - start };
}

function median(values) {
  return Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
}

try {
  for (const file of ['CoastLayout.ts', 'RockGeometry.ts', 'RockDistanceField.ts']) {
    // The V4.3 silhouette intentionally changed. Compare both bakers on identical new geometry.
    const content = file !== 'RockDistanceField.ts' ? readFileSync(path.join(root, 'src/ocean', file)) : execFileSync('git', ['show', baseline + ':src/ocean/' + file], { cwd: root });
    writeFileSync(path.join(tmp, file), content);
  }
  const before = await loadVersion('before', tmp);
  const after = await loadVersion('after', path.join(root, 'src/ocean'));
  console.log(process.version, baseline, 'vs working tree. Median ms, 1 warm-up + 7 alternating runs.');
  const rows = [];
  for (const tier of ['high', 'medium', 'low']) {
    const times = { before: [], after: [] };
    for (let round = 0; round < 8; round++) {
      const [a, b] = round % 2
        ? [run(after, tier), run(before, tier)].reverse()
        : [run(before, tier), run(after, tier)];
      assertSameField(a.field, b.field);
      for (const [index, m] of a.meshes.entries()) {
        const n = b.meshes[index];
        assert.deepEqual(m.worldPositions, n.worldPositions);
        assert.deepEqual(m.indices, n.indices);
        assert.deepEqual(m.bounds, n.bounds);
        for (const key of Object.keys(m.geometry.attributes)) {
          assert.deepEqual(m.geometry.attributes[key].array, n.geometry.attributes[key].array);
        }
        m.geometry.dispose();
        n.geometry.dispose();
      }
      if (round > 0) {
        for (const [name, { geometry, sdf, total }] of [['before', a], ['after', b]]) {
          times[name].push({ geometry, sdf, total });
        }
      }
    }
    for (const [name, samples] of Object.entries(times)) {
      rows.push({ tier, name, geometry: median(samples.map(t => t.geometry)),
        sdf: median(samples.map(t => t.sdf)), total: median(samples.map(t => t.total)) });
    }
  }
  console.table(rows);

  // Exercise rectangular cells, narrow masks, clipped rocks, and runs touching grid edges.
  const rocks = after.buildAllCoastalRockMeshes('low');
  const clipped = rocks.map((m, index) => ({
    ...m,
    worldPositions: m.worldPositions.map((p, i) => {
      if (i % 3 === 0) return p + (index % 2 ? 4 : -5);
      if (i % 3 === 2) return p + (index % 2 ? 5 : -8);
      return p;
    }),
  }));
  for (const [gridX, gridZ] of [[1, 1], [2, 4], [4, 2], [11, 110], [160, 35], [123, 97], [95, 164], [151, 96]]) {
    for (const maxDist of [0.02, 0.19, 1.5, 5, 20]) {
      const cfg = { ...after.getSdfConfigForTier('low'), gridX, gridZ, maxDist };
      for (const input of [rocks, clipped]) {
        assertSameField(new before.RockDistanceField(input, cfg), new after.RockDistanceField(input, cfg));
      }
    }
  }
  for (const rock of rocks) rock.geometry.dispose();
  console.log('PASS: identical meshes, SDF volumes, atlases and splash contours on all tiers + 80 grid cases.');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
