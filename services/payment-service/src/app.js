// payment-service: charges the server-side premium of a policy, then activates it. Idempotent per (user, Idempotency-Key).
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  callService, createServiceApp, finalizeApp, HttpError, isStaff, log, openDb, requireInternal, requireRole, requireUser,
  SERVICE_IDENTITY, validate, z,
} from '@insure/common';
import { brandOf, chargeCard, expiryValid, luhnValid } from './card.js';

const NAME = 'payment-service';
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POLICY_URL = process.env.POLICY_URL || 'http://127.0.0.1:8003';
const NOTIFICATION_URL = process.env.NOTIFICATION_URL || 'http://127.0.0.1:8104';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL CHECK (status IN ('PROCESSING','CAPTURED','FAILED','REFUND_PENDING')),
  failure_reason TEXT,
  card_brand TEXT,
  card_last4 TEXT,
  acquirer_ref TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
-- At most one in-flight or successful payment per policy: blocks double charging even with different idempotency keys.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_policy_live ON payments(policy_id) WHERE status IN ('PROCESSING','CAPTURED');
`;

const PaymentIn = z
  .object({
    policy_id: z.string().uuid(),
    card: z
      .object({
        number: z.string().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^\d{12,19}$/)),
        expiry: z.string(),
        cvv: z.string().regex(/^\d{3,4}$/),
        holder: z.string().trim().min(2).max(80),
      })
      .strict(),
  })
  .strict();

const defaultDeps = {
  getPolicy: (policyId, user, requestId) => callService(POLICY_URL, `/policies/${encodeURIComponent(policyId)}`, { user, requestId }),
  activatePolicy: (policyId, paymentId, requestId) =>
    callService(POLICY_URL, `/policies/${encodeURIComponent(policyId)}/activate`, {
      method: 'POST', body: { payment_id: paymentId }, user: SERVICE_IDENTITY(NAME), requestId,
    }),
  notify: (userId, subject, body, requestId) =>
    callService(NOTIFICATION_URL, '/notifications', { method: 'POST', body: { user_id: userId, subject, body }, user: SERVICE_IDENTITY(NAME), requestId })
      .catch(() => null),
};

export function createApp(deps = defaultDeps) {
  const db = openDb(SERVICE_DIR, SCHEMA);
  const app = createServiceApp(NAME);
  app.use(requireInternal);
  const byId = db.prepare('SELECT * FROM payments WHERE id = ?');

  app.post('/payments', requireRole('customer'), async (req, res) => {
    const key = req.get('idempotency-key');
    if (!key || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new HttpError(400, 'idempotency_key_required');
    const body = validate(PaymentIn, req.body);
    if (!luhnValid(body.card.number)) throw new HttpError(422, 'invalid_card_number');
    if (!expiryValid(body.card.expiry)) throw new HttpError(422, 'card_expired');

    const replay = db.prepare('SELECT * FROM payments WHERE user_id = ? AND idempotency_key = ?').get(req.user.id, key);
    if (replay) {
      if (replay.policy_id !== body.policy_id) throw new HttpError(422, 'idempotency_key_reused');
      return res.status(200).json(replay);
    }

    // Ownership is enforced by policy-service because we call it with the end user's identity.
    const policy = await deps.getPolicy(body.policy_id, req.user, req.id);
    if (policy.status === 'ACTIVE') throw new HttpError(409, 'policy_already_paid');
    if (policy.status !== 'PENDING_PAYMENT') throw new HttpError(409, 'policy_not_payable');

    const id = `pay_${crypto.randomUUID().replaceAll('-', '')}`;
    try {
      db.prepare(`INSERT INTO payments (id, user_id, policy_id, idempotency_key, amount, status, card_brand, card_last4, created_at)
        VALUES (?, ?, ?, ?, ?, 'PROCESSING', ?, ?, ?)`)
        .run(id, req.user.id, policy.id, key, policy.premium, brandOf(body.card.number), body.card.number.slice(-4), Date.now());
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) throw new HttpError(409, 'payment_in_progress_or_done');
      throw err;
    }

    const result = await chargeCard({ number: body.card.number, amount: policy.premium });
    if (!result.ok) {
      db.prepare("UPDATE payments SET status = 'FAILED', failure_reason = ? WHERE id = ?").run(result.reason, id);
      log(NAME, 'warning', 'payment declined', { paymentId: id, policyId: policy.id });
      return res.status(402).json({ error: result.reason, payment: byId.get(id) });
    }
    db.prepare("UPDATE payments SET status = 'CAPTURED', acquirer_ref = ? WHERE id = ?").run(result.reference, id);

    try {
      await deps.activatePolicy(policy.id, id, req.id);
    } catch (err) {
      // Money taken but policy not issued: flag for refund/reconciliation rather than silently losing it.
      db.prepare("UPDATE payments SET status = 'REFUND_PENDING', failure_reason = ? WHERE id = ?").run('activation_failed', id);
      log(NAME, 'error', 'activation failed after capture', { paymentId: id, policyId: policy.id, err: err.message });
      throw new HttpError(502, 'policy_activation_failed', { payment_id: id });
    }
    await deps.notify(req.user.id, 'Payment received', `We received INR ${policy.premium.toFixed(2)} for policy ${policy.policy_number}.`, req.id);
    log(NAME, 'info', 'payment captured', { paymentId: id, policyId: policy.id });
    res.status(201).json(byId.get(id));
  });

  app.get('/payments', requireUser, (req, res) => {
    const rows = isStaff(req.user) && req.query.all === 'true'
      ? db.prepare('SELECT * FROM payments ORDER BY created_at DESC LIMIT 500').all()
      : db.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
    res.json({ items: rows });
  });

  app.get('/payments/:id', requireUser, (req, res) => {
    const row = byId.get(req.params.id);
    if (!row || (row.user_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'payment_not_found');
    res.json(row);
  });

  return finalizeApp(app, NAME);
}
