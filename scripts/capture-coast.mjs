#!/usr/bin/env node
/**
 * Seawave V4.2 Deterministic Coastal Capture CLI (`npm run capture:coast`)
 * Example:
 *   npm run capture:coast -- --seed 4201 --weather windy --camera C2 --fps 30 --seconds 20
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const pyScript = path.join(ROOT, 'scripts', 'capture-coast.py');
execFileSync('python3', [pyScript, ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: 'inherit',
});
