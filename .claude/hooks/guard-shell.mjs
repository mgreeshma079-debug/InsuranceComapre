// PreToolUse(Bash|PowerShell): AUTHORIZATION for shell commands.
// settings.json permission rules are prefix matches; this hook catches what prefixes cannot
// (secrets read through pipes, curl|sh, env dumps, destructive git, bypassing verification).
import { ask, deny, readInput } from './lib.mjs';

const input = await readInput();
const cmd = String(input.tool_input?.command || '');

const DENY = [
  [/\b(cat|type|gc|get-content|more|less|head|tail|sls|select-string|grep|rg|findstr|copy|cp|scp|notepad)\b[^\n]*(\.env(?!\.example)\b|\.pem\b|[\\/]keys[\\/]|\.local-credentials)/i,
    'reading secret files (.env, keys, *.pem, .local-credentials.txt) - use .env.example to learn variable names'],
  [/\bprintenv\b|\b(get-childitem|gci|dir|ls)\s+env:|\$env:\w*(TOKEN|SECRET|PASSWORD)|\$\{?\w*(TOKEN|SECRET|PASSWORD)\}?/i,
    'printing secret environment variables'],
  [/\b(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)\b[^|\n]*\|\s*(sh|bash|zsh|iex|invoke-expression|python|node)\b/i,
    'piping downloaded content into an interpreter'],
  [/\brm\s+-\w*r\w*\s+(\/|~|\*|\.{1,2})(\s|$)|\bremove-item\b[^\n]*-recurse[^\n]*\s(\\|\/|[a-z]:\\?|\*|\.{1,2})(\s|$)/i,
    'recursive delete of a root, home or the whole project directory'],
  [/\bgit\s+push\b[^\n]*(--force\b|\s-f\b)|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-\w*f/i,
    'destructive git history / working-tree operation'],
  [/--no-verify\b|\bpytest\b[^\n]*(--co\b|-k\s+["']?not\b)|\bnode\b[^\n]*--test-skip-pattern/i,
    'bypassing or skipping verification'],
  [/\bnpm\s+publish\b|\btwine\s+upload\b/i, 'publishing packages from the agent'],
];

const ASK = [
  [/\b(npm|pnpm|yarn)\s+(i|install|add)\s+(?!--)[\w@]/i, 'adding a new npm dependency - confirm the package is needed'],
  [/\bpip\s+install\s+(?!-r\b|-e\b|--)[\w]/i, 'adding a new Python dependency - pin it in the service requirements.txt'],
  [/\bdocker\s+(run|rm|rmi|system\s+prune|volume\s+rm)\b/i, 'docker container / volume changes'],
  [/\bgit\s+push\b/i, 'pushing to a remote'],
  [/\b(del|erase|rm|remove-item)\b[^\n]*services[\\/]/i, 'deleting files inside a microservice'],
];

for (const [re, why] of DENY) if (re.test(cmd)) deny(`Blocked by harness (guard-shell): ${why}.`);
for (const [re, why] of ASK) if (re.test(cmd)) ask(`Harness (guard-shell): ${why}.`);
process.exit(0);
