// SessionStart: CONTEXT injection. Tells the agent the live state of the stack before it starts working.
import { addContext, loadServices, readInput } from './lib.mjs';

await readInput();
const rows = await Promise.all(loadServices().map(async (s) => {
  const url = s.lang === 'react' ? `http://localhost:${s.port}/` : `http://127.0.0.1:${s.port}/health`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(800) });
    return `${s.name}:${r.ok ? 'up' : 'down'}`;
  } catch {
    return `${s.name}:down`;
  }
}));
addContext(
  `InsureCompare harness context. Live service status: ${rows.join(', ')}. ` +
  'Read CLAUDE.md and docs/ARCHITECTURE.md before changing code. AuthZ belongs in the owning service; ' +
  'run `npm run test:svc -- <service>` after changes (the Stop hook enforces it).',
);
