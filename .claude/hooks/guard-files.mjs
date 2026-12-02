// PreToolUse(Read|Edit|Write|MultiEdit|NotebookEdit): AUTHORIZATION for file access.
//  1. protected paths: secrets, keys, the harness itself, lockfile, service databases
//  2. content check: refuses to write a hardcoded private key / cloud token / JWT into source
import { deny, PROTECTED_PATHS, readInput, rel, SECRET_PATTERNS } from './lib.mjs';

const input = await readInput();
const tool = input.tool_name || '';
const ti = input.tool_input || {};
const file = rel(ti.file_path || ti.notebook_path || '');

for (const p of PROTECTED_PATHS) {
  if (!p.re.test(file)) continue;
  if (tool === 'Read' && !p.blockRead) continue; // reading the lockfile / harness is fine, changing it is not
  deny(`Blocked by harness (guard-files): ${file} is protected - ${p.why}.`);
}

if (tool !== 'Read') {
  const text = [ti.content, ti.new_string, ...(ti.edits || []).map((e) => e.new_string)].filter(Boolean).join('\n');
  for (const re of SECRET_PATTERNS) {
    if (re.test(text)) {
      deny(`Blocked by harness (guard-files): new content for ${file} looks like a hardcoded secret. Read it from an environment variable instead.`);
    }
  }
}
process.exit(0);
