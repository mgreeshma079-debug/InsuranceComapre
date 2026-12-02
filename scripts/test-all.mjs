// Runs unit tests for every backend service (or the ones named). Exit code != 0 if any fail.
// Usage: npm test | npm run test:svc -- payment-service [--quiet]
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { color, pyEnv, ROOT, loadServices, venvPython } from './lib.mjs';

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const names = args.filter((a) => !a.startsWith('--'));
const all = loadServices().filter((s) => s.lang !== 'react');
const unknown = names.filter((n) => !all.some((s) => s.name === n));
if (unknown.length) {
  console.error(`Unknown service(s): ${unknown.join(', ')}`);
  process.exit(2);
}
const targets = all.filter((s) => names.length === 0 || names.includes(s.name));

const results = [];
for (const [i, svc] of targets.entries()) {
  const cwd = path.join(ROOT, svc.dir);
  const r = svc.lang === 'python'
    ? spawnSync(venvPython(), ['-m', 'pytest', '-q', '-p', 'no:cacheprovider'], { cwd, env: pyEnv(), encoding: 'utf8' })
    : spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', 'test/**/*.test.js'], { cwd, encoding: 'utf8' });
  const ok = r.status === 0;
  results.push({ name: svc.name, ok });
  console.log(`${color(i, svc.name.padEnd(22))} ${ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m'}`);
  if (!ok || !quiet) {
    const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (out) console.log(ok ? out.split('\n').slice(-6).join('\n') : out);
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} services passed`);
process.exit(failed.length ? 1 : 0);
