// PostToolUse(Edit|Write|MultiEdit): fast VERIFICATION after every edit.
//  - syntax check: python -m py_compile / node --check / JSON.parse
//  - records which services were touched, so the Stop gate runs exactly their tests
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { block, PROJECT, readInput, rel, serviceOf, STATE_DIR } from './lib.mjs';

const input = await readInput();
const filePath = input.tool_input?.file_path;
if (!filePath) process.exit(0);
const abs = path.resolve(PROJECT, filePath);
const file = rel(abs);
if (!fs.existsSync(abs)) process.exit(0);

const venvPy = process.platform === 'win32' ? path.join(PROJECT, '.venv', 'Scripts', 'python.exe') : path.join(PROJECT, '.venv', 'bin', 'python');
const python = fs.existsSync(venvPy) ? venvPy : 'python';

let error = null;
if (file.endsWith('.py')) {
  const r = spawnSync(python, ['-m', 'py_compile', abs], { encoding: 'utf8' });
  if (r.status !== 0) error = r.stderr || r.stdout;
} else if (/\.(m?js|cjs)$/.test(file)) {
  const r = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
  if (r.status !== 0) error = r.stderr || r.stdout;
} else if (file.endsWith('.json')) {
  try { JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { error = e.message; }
}

const svc = serviceOf(abs);
if (svc) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const stateFile = path.join(STATE_DIR, `touched-${input.session_id || 'default'}.json`);
  let touched = [];
  try { touched = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first edit this session */ }
  if (!touched.includes(svc)) fs.writeFileSync(stateFile, JSON.stringify([...touched, svc]));
}

if (error) block(`Harness (post-edit-verify): syntax check failed for ${file}. Fix it before continuing:\n${error.slice(0, 2000)}`);
process.exit(0);
