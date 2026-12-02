// Shared helpers for Claude Code hooks. Hooks receive JSON on stdin and answer with JSON on stdout.
import fs from 'node:fs';
import path from 'node:path';

export const PROJECT = process.env.CLAUDE_PROJECT_DIR || process.cwd();
export const STATE_DIR = path.join(PROJECT, '.claude', 'state');

export async function readInput() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

function respond(obj) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

/** PreToolUse: refuse the tool call. The reason is shown to Claude so it can change course. */
export const deny = (reason) => respond({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

/** PreToolUse: force a human confirmation even if a permission rule would allow it. */
export const ask = (reason) => respond({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } });

/** PostToolUse / Stop: block and feed `reason` back to Claude as something it must fix. */
export const block = (reason) => respond({ decision: 'block', reason });

/** SessionStart: inject extra context into the conversation. */
export const addContext = (text) => respond({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } });

export const rel = (p) => path.relative(PROJECT, path.resolve(PROJECT, p || '')).replaceAll('\\', '/');

export function loadServices() {
  try { return JSON.parse(fs.readFileSync(path.join(PROJECT, 'services.json'), 'utf8')).services; } catch { return []; }
}

/** Map a file to the service that owns it. '*' = shared lib (affects every service). */
export function serviceOf(file) {
  const r = rel(file);
  const hit = loadServices().find((s) => r.startsWith(`${s.dir}/`));
  if (hit) return hit.lang === 'react' ? 'frontend' : hit.name;
  if (r.startsWith('libs/')) return '*';
  return null;
}

export const PROTECTED_PATHS = [
  { re: /(^|\/)\.env$|(^|\/)\.env\.(?!example$)[^/]+$/, why: 'secrets live in .env - edit it yourself; the agent must not read or write it', blockRead: true },
  { re: /(^|\/)\.local-credentials\.txt$/, why: 'bootstrap credentials', blockRead: true },
  { re: /\.pem$|(^|\/)keys\//, why: 'private key material', blockRead: true },
  { re: /^\.claude\/(settings\.json|hooks\/)/, why: 'the agent may not weaken its own guardrails - a human changes the harness', blockRead: false },
  { re: /(^|\/)package-lock\.json$/, why: 'lockfile is managed by npm install, not by hand', blockRead: false },
  { re: /(^|\/)data\/[^/]*\.sqlite/, why: 'service databases - go through the owning service API', blockRead: false },
];

export const SECRET_PATTERNS = [
  /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/,
];
