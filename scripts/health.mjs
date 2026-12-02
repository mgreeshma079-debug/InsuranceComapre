// Pings /health of every service. Exit 1 if any is down.
import { loadServices } from './lib.mjs';

const rows = await Promise.all(loadServices().map(async (s) => {
  const url = s.lang === 'react' ? `http://localhost:${s.port}/` : `http://127.0.0.1:${s.port}/health`;
  const t = Date.now();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2500) });
    return { service: s.name, lang: s.lang, port: s.port, status: r.ok ? 'UP' : `HTTP ${r.status}`, ms: Date.now() - t };
  } catch {
    return { service: s.name, lang: s.lang, port: s.port, status: 'DOWN', ms: null };
  }
}));
console.table(rows);
process.exit(rows.every((r) => r.status === 'UP') ? 0 : 1);
