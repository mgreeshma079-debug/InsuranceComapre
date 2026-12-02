// Stop: VERIFICATION gate. Claude cannot finish while unit tests of the services it changed are failing
// (or the React app no longer builds, if the frontend was touched).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { block, PROJECT, readInput, STATE_DIR } from './lib.mjs';

const input = await readInput();
if (input.stop_hook_active) process.exit(0); // already blocked once this cycle - let Claude report instead of looping

const stateFile = path.join(STATE_DIR, `touched-${input.session_id || 'default'}.json`);
let touched = [];
try { touched = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { process.exit(0); }
if (touched.length === 0) process.exit(0);

const strip = (s) => (s || '').replaceAll(/\x1b\[[0-9;]*m/g, '');
const problems = [];

const backend = touched.filter((s) => s !== 'frontend');
if (backend.length) {
  const args = backend.includes('*') ? [] : backend; // shared lib changed -> every service
  const r = spawnSync(process.execPath, ['scripts/test-all.mjs', ...args, '--quiet'], { cwd: PROJECT, encoding: 'utf8', timeout: 280_000 });
  if (r.status !== 0) problems.push(`Unit tests failed (${args.join(', ') || 'all services'}):\n${strip(r.stdout + r.stderr).slice(-3500)}`);
}
if (touched.includes('frontend')) {
  const r = spawnSync(process.execPath, [path.join(PROJECT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'error'], { cwd: path.join(PROJECT, 'frontend'), encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 0) problems.push(`Frontend build failed:\n${strip(r.stdout + r.stderr).slice(-2000)}`);
}

if (problems.length) {
  block(`Harness (stop-gate): verification failed. Fix this before finishing, or explain to the user why you cannot:\n\n${problems.join('\n\n')}`);
}
fs.rmSync(stateFile, { force: true });
process.exit(0);
