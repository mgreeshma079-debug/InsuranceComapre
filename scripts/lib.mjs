// Shared helpers for repo scripts (no dependencies - runs before npm install).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const IS_WIN = process.platform === 'win32';

export function loadServices() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'services.json'), 'utf8')).services;
}

/** Parse .env into an object WITHOUT printing it. */
export function loadEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    const eq = trimmed.indexOf('=');
    if (trimmed.startsWith('#') || eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (/^[A-Za-z_]\w*$/.test(key)) out[key] = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

export function venvPython() {
  const p = IS_WIN ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
  if (fs.existsSync(p)) return p;
  return IS_WIN ? 'python' : 'python3';
}

export function pyEnv(extra = {}) {
  const sep = IS_WIN ? ';' : ':';
  return { ...process.env, PYTHONPATH: [path.join(ROOT, 'libs', 'py-common'), process.env.PYTHONPATH].filter(Boolean).join(sep), PYTHONUTF8: '1', ...extra };
}

export const COLORS = [36, 35, 33, 32, 34, 91, 92, 93, 94, 95, 96];
export const color = (i, s) => `\x1b[${COLORS[i % COLORS.length]}m${s}\x1b[0m`;
