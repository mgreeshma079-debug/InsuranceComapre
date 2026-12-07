// Guardrail event log for Node services. Python services expose the same summary shape.
// `detail` must never contain PII: callers pass short codes only.
import crypto from 'node:crypto';

export const GUARDRAIL_SCHEMA = `
CREATE TABLE IF NOT EXISTS guardrail_events (
  id TEXT PRIMARY KEY,
  service TEXT NOT NULL,
  rule TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warn','block')),
  user_id TEXT,
  ref TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guardrail_events_created ON guardrail_events(created_at);`;

const SEVERITIES = new Set(['info', 'warn', 'block']);
const clip = (v, n) => (v === undefined || v === null ? null : String(v).slice(0, n));

export function recordGuardrail(db, service, rule, { severity = 'warn', userId, ref, detail } = {}) {
  const id = crypto.randomUUID();
  db.prepare(
    'INSERT INTO guardrail_events (id, service, rule, severity, user_id, ref, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, String(service), clip(rule, 80), SEVERITIES.has(severity) ? severity : 'warn', clip(userId, 100), clip(ref, 100), clip(detail, 200), Date.now());
  return id;
}

/**
 * { service, since_days, total, by_rule: [{rule, severity, count}], recent: [{rule, severity, ref, detail, created_at}] }
 * recent = newest 50 events; created_at in epoch milliseconds. `service` filters rows when given.
 */
export function guardrailSummary(db, days = 30, service = null) {
  const sinceDays = Number.isFinite(Number(days)) && Number(days) > 0 ? Number(days) : 30;
  const since = Date.now() - sinceDays * 86_400_000;
  const where = service ? 'created_at >= ? AND service = ?' : 'created_at >= ?';
  const args = service ? [since, service] : [since];
  const byRule = db
    .prepare(`SELECT rule, severity, COUNT(*) AS count FROM guardrail_events WHERE ${where} GROUP BY rule, severity ORDER BY count DESC, rule`)
    .all(...args)
    .map((r) => ({ rule: r.rule, severity: r.severity, count: Number(r.count) }));
  const recent = db
    .prepare(`SELECT rule, severity, ref, detail, created_at FROM guardrail_events WHERE ${where} ORDER BY created_at DESC, rowid DESC LIMIT 50`)
    .all(...args)
    .map((r) => ({ rule: r.rule, severity: r.severity, ref: r.ref, detail: r.detail, created_at: Number(r.created_at) }));
  let name = service;
  if (!name) {
    const names = db.prepare('SELECT DISTINCT service FROM guardrail_events').all().map((r) => r.service);
    name = names.length === 1 ? names[0] : null;
  }
  return { service: name, since_days: sinceDays, total: byRule.reduce((n, r) => n + r.count, 0), by_rule: byRule, recent };
}
