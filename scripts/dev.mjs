// Runs every microservice + the React app natively in one terminal with prefixed, coloured logs.
// Usage: npm run dev                      (all)
//        npm run dev -- auth-service quote-service
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { color, IS_WIN, loadEnv, loadServices, pyEnv, ROOT, venvPython } from './lib.mjs';

const fileEnv = loadEnv();
if (!fileEnv.INTERNAL_SERVICE_TOKEN) {
  console.error('No .env found (or INTERNAL_SERVICE_TOKEN missing). Run: npm run setup');
  process.exit(1);
}

const wanted = process.argv.slice(2);
const services = loadServices().filter((s) => wanted.length === 0 || wanted.includes(s.name));
const width = Math.max(...services.map((s) => s.name.length));
const children = [];

function commandFor(svc) {
  const cwd = path.join(ROOT, svc.dir);
  const env = { ...process.env, ...fileEnv, PORT: String(svc.port) };
  if (svc.lang === 'python') {
    return { cmd: venvPython(), args: ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(svc.port), '--reload', '--no-access-log'], cwd, env: pyEnv(env) };
  }
  if (svc.lang === 'react') {
    return { cmd: process.execPath, args: [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(svc.port), '--strictPort'], cwd, env };
  }
  return { cmd: process.execPath, args: ['--watch', '--disable-warning=ExperimentalWarning', 'src/server.js'], cwd, env };
}

services.forEach((svc, i) => {
  const { cmd, args, cwd, env } = commandFor(svc);
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = color(i, `[${svc.name.padEnd(width)}]`);
  for (const stream of [child.stdout, child.stderr]) {
    readline.createInterface({ input: stream }).on('line', (line) => console.log(`${prefix} ${line}`));
  }
  child.on('exit', (code) => console.log(`${prefix} exited with code ${code}`));
  children.push(child);
  console.log(`${prefix} starting on :${svc.port} (${svc.lang})`);
});

console.log(`\nGateway: http://127.0.0.1:8080/health/all   Frontend: http://localhost:5173   (Ctrl+C to stop)\n`);

function shutdown() {
  for (const c of children) {
    if (c.exitCode !== null) continue;
    if (IS_WIN) spawn('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    else c.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 500);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
