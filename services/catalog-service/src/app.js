// catalog-service: insurers, plans, categories. Reads are public (via gateway); writes are admin-only.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServiceApp, finalizeApp, HttpError, openDb, requireInternal, requireRole, validate, z } from '@insure/common';
import { CATEGORIES, PLANS } from './seed.js';

const NAME = 'catalog-service';
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  insurer TEXT NOT NULL,
  name TEXT NOT NULL,
  base_rate REAL NOT NULL,
  max_sum_insured INTEGER,
  max_entry_age INTEGER,
  claim_settlement_ratio REAL,
  rating REAL,
  features TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1
);`;

const CategoryId = z.enum(['health', 'life', 'motor', 'travel']);

const PlanIn = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{3,60}$/),
    category: CategoryId,
    insurer: z.string().trim().min(2).max(80),
    name: z.string().trim().min(2).max(80),
    base_rate: z.number().positive().max(100000),
    max_sum_insured: z.number().int().positive().optional(),
    max_entry_age: z.number().int().min(18).max(100).optional(),
    claim_settlement_ratio: z.number().min(0).max(100).optional(),
    rating: z.number().min(0).max(5).optional(),
    features: z.array(z.string().trim().max(120)).max(15).default([]),
  })
  .strict();

const out = (row) => (row ? { ...row, features: JSON.parse(row.features), active: Boolean(row.active) } : row);

export function createApp() {
  const db = openDb(SERVICE_DIR, SCHEMA);
  const insert = db.prepare(`INSERT OR IGNORE INTO plans (id, category, insurer, name, base_rate, max_sum_insured, max_entry_age,
    claim_settlement_ratio, rating, features) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const upsertPlan = (p) =>
    insert.run(p.id, p.category, p.insurer, p.name, p.base_rate, p.max_sum_insured ?? null, p.max_entry_age ?? null,
      p.claim_settlement_ratio ?? null, p.rating ?? null, JSON.stringify(p.features ?? []));
  PLANS.forEach(upsertPlan);

  const app = createServiceApp(NAME);
  app.use(requireInternal);

  app.get('/categories', (_req, res) => res.json({ items: CATEGORIES }));

  app.get('/plans', (req, res) => {
    const category = req.query.category ? validate(CategoryId, req.query.category) : null;
    const rows = category
      ? db.prepare('SELECT * FROM plans WHERE active = 1 AND category = ? ORDER BY rating DESC').all(category)
      : db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY category, rating DESC').all();
    res.json({ items: rows.map(out) });
  });

  app.get('/plans/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.id);
    if (!row) throw new HttpError(404, 'plan_not_found');
    res.json(out(row));
  });

  app.get('/insurers', (_req, res) => {
    const rows = db.prepare('SELECT insurer, COUNT(*) AS plans, ROUND(AVG(claim_settlement_ratio),1) AS avg_csr FROM plans WHERE active = 1 GROUP BY insurer ORDER BY insurer').all();
    res.json({ items: rows });
  });

  app.post('/plans', requireRole('admin'), (req, res) => {
    const plan = validate(PlanIn, req.body);
    if (db.prepare('SELECT 1 FROM plans WHERE id = ?').get(plan.id)) throw new HttpError(409, 'plan_exists');
    upsertPlan(plan);
    res.status(201).json(out(db.prepare('SELECT * FROM plans WHERE id = ?').get(plan.id)));
  });

  app.patch('/plans/:id/active', requireRole('admin'), (req, res) => {
    const { active } = validate(z.object({ active: z.boolean() }).strict(), req.body);
    const r = db.prepare('UPDATE plans SET active = ? WHERE id = ?').run(active ? 1 : 0, req.params.id);
    if (r.changes === 0) throw new HttpError(404, 'plan_not_found');
    res.json(out(db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.id)));
  });

  return finalizeApp(app, NAME);
}
