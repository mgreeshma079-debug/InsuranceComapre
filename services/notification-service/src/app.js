// notification-service: stores in-app notifications and "sends" email via a pluggable channel (console in dev).
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServiceApp, finalizeApp, HttpError, log, openDb, requireInternal, requireRole, requireUser, validate, z } from '@insure/common';

const NAME = 'notification-service';
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, created_at);`;

const NotificationIn = z
  .object({
    user_id: z.string().min(1).max(64),
    subject: z.string().trim().min(1).max(150),
    body: z.string().trim().min(1).max(2000),
    channel: z.enum(['in_app', 'email', 'sms']).default('in_app'),
  })
  .strict();

const consoleChannel = { send: (n) => log(NAME, 'info', 'dispatch', { channel: n.channel, userId: n.user_id, subject: n.subject }) };

export function createApp({ channel = consoleChannel } = {}) {
  const db = openDb(SERVICE_DIR, SCHEMA);
  const app = createServiceApp(NAME);
  app.use(requireInternal);

  // Only other services may create notifications (prevents users spamming / phishing other users).
  app.post('/notifications', requireRole('service'), (req, res) => {
    const n = validate(NotificationIn, req.body);
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO notifications (id, user_id, channel, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, n.user_id, n.channel, n.subject, n.body, Date.now());
    channel.send(n);
    res.status(201).json({ id });
  });

  app.get('/notifications', requireUser, (req, res) => {
    const items = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').all(req.user.id)
      .map((n) => ({ ...n, read: Boolean(n.read) }));
    res.json({ items, unread: items.filter((n) => !n.read).length });
  });

  app.post('/notifications/:id/read', requireUser, (req, res) => {
    const r = db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    if (r.changes === 0) throw new HttpError(404, 'notification_not_found');
    res.json({ ok: true });
  });

  return finalizeApp(app, NAME);
}
