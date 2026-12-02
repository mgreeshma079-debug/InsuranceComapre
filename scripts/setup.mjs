// One-time local setup: .env with random secrets, Python venv + deps, npm workspaces install.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { IS_WIN, ROOT, venvPython } from './lib.mjs';

const run = (cmd, args, opts = {}) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: IS_WIN && cmd === 'npm', ...opts });
  if (r.status !== 0) {
    console.error(`FAILED: ${cmd} ${args.join(' ')}`);
    process.exit(r.status ?? 1);
  }
};

// 1. .env - generate secrets once, never overwrite an existing file.
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  console.log('.env exists - leaving it untouched');
} else {
  const secret = () => crypto.randomBytes(32).toString('base64url');
  const pw = () => `${crypto.randomBytes(9).toString('base64url')}9a`;
  const adminPw = pw();
  const agentPw = pw();
  const content = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8')
    .replace('INTERNAL_SERVICE_TOKEN=change-me-run-npm-run-setup', `INTERNAL_SERVICE_TOKEN=${secret()}`)
    .replace(/^ADMIN_PASSWORD=.*$/m, `ADMIN_PASSWORD=${adminPw}`)
    .replace(/^AGENT_PASSWORD=.*$/m, `AGENT_PASSWORD=${agentPw}`);
  fs.writeFileSync(envFile, content, { mode: 0o600 });
  const credsFile = path.join(ROOT, '.local-credentials.txt');
  fs.writeFileSync(credsFile, `Local bootstrap logins (dev only, gitignored)\nadmin@insurecompare.local  ${adminPw}\nagent@insurecompare.local  ${agentPw}\n`, { mode: 0o600 });
  console.log(`Created .env with random secrets. Bootstrap logins written to ${path.basename(credsFile)} (gitignored).`);
}

// 2. Python venv
if (!fs.existsSync(path.join(ROOT, '.venv'))) run(IS_WIN ? 'python' : 'python3', ['-m', 'venv', '.venv']);
run(venvPython(), ['-m', 'pip', 'install', '--upgrade', 'pip', '-q']);
run(venvPython(), ['-m', 'pip', 'install', '-r', 'requirements-dev.txt', '-q']);

// 3. Node workspaces
if (!process.argv.includes('--skip-npm')) run('npm', ['install']);

console.log('\nSetup complete. Next: npm run dev   (then open http://localhost:5173)');
