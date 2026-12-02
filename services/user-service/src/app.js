// user-service: customer profile + KYC. PAN is sensitive PII -> stored, but only ever returned masked.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServiceApp, finalizeApp, HttpError, openDb, requireInternal, requireRole, requireUser, validate, z } from '@insure/common';

const NAME = 'user-service';
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  full_name TEXT,
  phone TEXT,
  dob TEXT,
  gender TEXT,
  address TEXT,
  city TEXT,
  pincode TEXT,
  pan TEXT,
  kyc_status TEXT NOT NULL DEFAULT 'PENDING',
  updated_at INTEGER NOT NULL
);`;

const ProfileIn = z
  .object({
    full_name: z.string().trim().min(2).max(100).optional(),
    phone: z.string().regex(/^\+?\d{10,13}$/).optional(),
    dob: z.string().date().optional(),
    gender: z.enum(['male', 'female', 'other']).optional(),
    address: z.string().trim().max(300).optional(),
    city: z.string().trim().max(80).optional(),
    pincode: z.string().regex(/^\d{6}$/).optional(),
  })
  .strict();

const KycIn = z.object({ pan: z.string().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'invalid PAN format') }).strict();

export const maskPan = (pan) => (pan ? `${pan.slice(0, 2)}XXXXX${pan.slice(-3)}` : null);
const out = (row) => (row ? { ...row, pan: maskPan(row.pan) } : row);

export function createApp() {
  const db = openDb(SERVICE_DIR, SCHEMA);
  const app = createServiceApp(NAME);
  app.use(requireInternal);

  const getOrCreate = (user) => {
    let row = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id);
    if (!row) {
      db.prepare('INSERT INTO profiles (user_id, email, updated_at) VALUES (?, ?, ?)').run(user.id, user.email, Date.now());
      row = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id);
    }
    return row;
  };

  app.get('/me', requireUser, (req, res) => res.json(out(getOrCreate(req.user))));

  app.put('/me', requireUser, (req, res) => {
    const body = validate(ProfileIn, req.body);
    getOrCreate(req.user);
    const fields = Object.keys(body);
    if (fields.length) {
      // Column names come from the zod whitelist above, never from user input directly.
      const sets = fields.map((f) => `${f} = ?`).join(', ');
      db.prepare(`UPDATE profiles SET ${sets}, updated_at = ? WHERE user_id = ?`).run(...fields.map((f) => body[f]), Date.now(), req.user.id);
    }
    res.json(out(getOrCreate(req.user)));
  });

  app.post('/me/kyc', requireUser, (req, res) => {
    const { pan } = validate(KycIn, req.body);
    const profile = getOrCreate(req.user);
    if (!profile.full_name || !profile.dob) throw new HttpError(422, 'complete_profile_first');
    // Mock verification - in production call an NSDL/KRA KYC API here.
    db.prepare("UPDATE profiles SET pan = ?, kyc_status = 'VERIFIED', updated_at = ? WHERE user_id = ?").run(pan, Date.now(), req.user.id);
    res.json(out(getOrCreate(req.user)));
  });

  app.get('/', requireRole('admin', 'agent'), (_req, res) => {
    res.json({ items: db.prepare('SELECT * FROM profiles ORDER BY updated_at DESC LIMIT 200').all().map(out) });
  });

  return finalizeApp(app, NAME);
}
