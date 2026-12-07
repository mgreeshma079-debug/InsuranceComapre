// user-service: customer profile + KYC. PAN is sensitive PII -> stored, but only ever returned masked.
// KYC flow: PENDING (no PAN) -> DOCUMENT_REQUIRED (PAN entered) -> upload ID PDF -> VERIFIED | IN_REVIEW (staff) |
// back to DOCUMENT_REQUIRED (wrong document / staff rejection, with kyc_note).
// Invariants: one PAN per account (pan_in_use), one document file per account (kyc_document_reused),
// uploads only commit if kyc_version is unchanged since the check started, staff decide a specific document_id,
// and PDF bytes are only kept while a human review is pending.
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  azureChat,
  createServiceApp,
  finalizeApp,
  GUARDRAIL_SCHEMA,
  guardrailSummary,
  HttpError,
  openDb,
  recordGuardrail,
  requireInternal,
  requireRole,
  requireUser,
  validate,
  z,
} from '@insure/common';
import { buildMessages, decide, decodeBase64Strict, deterministicChecks, MAX_ATTEMPTS, MIN_TEXT_CHARS, parseAiReply, readPdf, safeFilename } from './kyc.js';

const NAME = 'user-service';
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KYC_DOCUMENT_PATH = '/me/kyc/document';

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
);
CREATE TABLE IF NOT EXISTS kyc_documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  pages INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content BLOB NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kyc_documents_user ON kyc_documents(user_id);
-- Hashes of every stored KYC document, kept when the document row itself is replaced or deleted,
-- so the same file cannot verify a second account.
CREATE TABLE IF NOT EXISTS kyc_document_hashes (
  user_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kyc_document_hashes_sha ON kyc_document_hashes(sha256);
-- Non-unique on purpose: older databases may already hold duplicate PANs.
CREATE INDEX IF NOT EXISTS idx_profiles_pan ON profiles(pan);
${GUARDRAIL_SCHEMA}`;

const PROFILE_MIGRATIONS = [
  ['kyc_note', 'ALTER TABLE profiles ADD COLUMN kyc_note TEXT'],
  ['kyc_attempts', 'ALTER TABLE profiles ADD COLUMN kyc_attempts INTEGER NOT NULL DEFAULT 0'],
  ['kyc_updated_at', 'ALTER TABLE profiles ADD COLUMN kyc_updated_at INTEGER'],
  // Bumped on every PAN / name / DOB change and every KYC status change (optimistic concurrency for uploads).
  ['kyc_version', 'ALTER TABLE profiles ADD COLUMN kyc_version INTEGER NOT NULL DEFAULT 0'],
];

function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(profiles)').all().map((c) => c.name));
  for (const [col, sql] of PROFILE_MIGRATIONS) if (!cols.has(col)) db.exec(sql);
}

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

const KycDocumentIn = z
  .object({
    doc_type: z.enum(['pan_card', 'aadhaar']),
    filename: z.string().trim().min(1).max(200),
    content_base64: z.string().min(1),
  })
  .strict();

const KycDecisionIn = z
  .object({
    decision: z.enum(['VERIFIED', 'REJECTED']),
    note: z.string().trim().min(3).max(500),
    document_id: z.string().min(1).max(64),
  })
  .strict();

const UserIdParam = z.string().min(1).max(100);

/** Only the last 4 characters stay visible: ABCDE1234F -> XXXXXX234F. */
export const maskPan = (pan) => (pan ? `${'X'.repeat(Math.max(pan.length - 4, 0))}${pan.slice(-4)}` : null);
// kyc_version is an internal concurrency token and is not part of the API.
const out = (row) => {
  if (!row) return row;
  const { kyc_version: _version, ...rest } = row;
  return { ...rest, pan: maskPan(row.pan) };
};

const SEVERITY = {
  kyc_attempt_limit: 'block',
  kyc_pan_in_use: 'block',
  kyc_ai_unavailable: 'info',
  kyc_ai_unreadable: 'info',
  kyc_dob_missing: 'info',
  kyc_aadhaar_needs_review: 'info',
  kyc_document_viewed: 'info',
};
// A PAN held by a profile in one of these states belongs to that account.
const PAN_HOLDING_STATES = ['VERIFIED', 'IN_REVIEW', 'DOCUMENT_REQUIRED'];

export function createApp({ aiChat = azureChat } = {}) {
  const db = openDb(SERVICE_DIR, SCHEMA);
  migrate(db);
  const app = createServiceApp(NAME, { largeJsonPaths: { [KYC_DOCUMENT_PATH]: '8mb' } });
  app.use(requireInternal);

  const guard = (rule, userId, ref, detail) => recordGuardrail(db, NAME, rule, { severity: SEVERITY[rule] || 'warn', userId, ref, detail });
  const getProfile = (userId) => db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId);
  const getOrCreate = (user) => {
    let row = getProfile(user.id);
    if (!row) {
      db.prepare('INSERT INTO profiles (user_id, email, updated_at) VALUES (?, ?, ?)').run(user.id, user.email, Date.now());
      row = getProfile(user.id);
    }
    return row;
  };
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  // Every KYC status change bumps kyc_version. `where` adds a guard clause; returns the number of rows changed.
  const setKyc = (userId, status, note, where = '', ...whereArgs) => {
    const now = Date.now();
    return Number(
      db
        .prepare(`UPDATE profiles SET kyc_status = ?, kyc_note = ?, kyc_updated_at = ?, updated_at = ?, kyc_version = kyc_version + 1 WHERE user_id = ?${where}`)
        .run(status, note, now, now, userId, ...whereArgs).changes,
    );
  };
  const deleteDocuments = (userId) => db.prepare('DELETE FROM kyc_documents WHERE user_id = ?').run(userId);
  // Data minimisation: once a document is decided, only the result JSON and the hash are kept.
  const purgeDocumentContent = (docId) => db.prepare("UPDATE kyc_documents SET content = x'' WHERE id = ?").run(docId);
  const latestDocument = (userId, cols) => db.prepare(`SELECT ${cols} FROM kyc_documents WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(userId);
  const panHeldElsewhere = (pan, userId) =>
    !!db
      .prepare(`SELECT 1 FROM profiles WHERE pan = ? AND user_id <> ? AND kyc_status IN (${PAN_HOLDING_STATES.map(() => '?').join(', ')}) LIMIT 1`)
      .get(pan, userId, ...PAN_HOLDING_STATES);
  const hashUsedElsewhere = (sha256, userId) => !!db.prepare('SELECT 1 FROM kyc_document_hashes WHERE sha256 = ? AND user_id <> ? LIMIT 1').get(sha256, userId);
  const documentMeta = (userId) => {
    const d = latestDocument(userId, 'id, doc_type, filename, size_bytes, pages, sha256, result, created_at');
    if (!d) return null;
    const { result, ...meta } = d;
    return { ...meta, result: JSON.parse(result) };
  };

  app.get('/me', requireUser, (req, res) => res.json(out(getOrCreate(req.user))));

  app.put('/me', requireUser, (req, res) => {
    const body = validate(ProfileIn, req.body);
    const before = getOrCreate(req.user);
    const fields = Object.keys(body);
    // Identity fields changed -> any document check in flight or already done no longer applies.
    const identityChanged = (body.full_name !== undefined && body.full_name !== before.full_name) || (body.dob !== undefined && body.dob !== before.dob);
    tx(() => {
      if (fields.length) {
        // Column names come from the zod whitelist above, never from user input directly.
        const sets = fields.map((f) => `${f} = ?`).join(', ');
        const bump = identityChanged ? ', kyc_version = kyc_version + 1' : '';
        db.prepare(`UPDATE profiles SET ${sets}, updated_at = ?${bump} WHERE user_id = ?`).run(...fields.map((f) => body[f]), Date.now(), req.user.id);
      }
      if (identityChanged && before.pan && ['VERIFIED', 'IN_REVIEW'].includes(before.kyc_status)) {
        deleteDocuments(req.user.id);
        setKyc(req.user.id, 'DOCUMENT_REQUIRED', 'Your name or date of birth changed. Upload your ID document again to complete KYC.');
      }
    });
    res.json(out(getOrCreate(req.user)));
  });

  app.post('/me/kyc', requireRole('customer'), (req, res) => {
    const { pan } = validate(KycIn, req.body);
    const profile = getOrCreate(req.user);
    if (!profile.full_name || !profile.dob) throw new HttpError(422, 'complete_profile_first');
    // One identity, one account. The guardrail detail never contains the PAN.
    if (panHeldElsewhere(pan, req.user.id)) {
      guard('kyc_pan_in_use', req.user.id, null, 'pan already linked to another profile');
      throw new HttpError(409, 'pan_in_use');
    }
    const samePan = profile.pan === pan;
    // Same PAN while verified or waiting for staff: nothing to redo.
    if (!(samePan && ['VERIFIED', 'IN_REVIEW'].includes(profile.kyc_status))) {
      tx(() => {
        deleteDocuments(req.user.id);
        db.prepare('UPDATE profiles SET pan = ? WHERE user_id = ?').run(pan, req.user.id);
        setKyc(req.user.id, 'DOCUMENT_REQUIRED', 'Upload your PAN card or Aadhaar card as a PDF to complete KYC.'); // bumps kyc_version
      });
    }
    res.json(out(getOrCreate(req.user)));
  });

  app.post(KYC_DOCUMENT_PATH, requireRole('customer'), async (req, res) => {
    const body = validate(KycDocumentIn, req.body);
    const userId = req.user.id;
    const profile = getOrCreate(req.user);
    if (!profile.pan) throw new HttpError(409, 'pan_required');
    if (profile.kyc_status === 'VERIFIED') throw new HttpError(409, 'already_verified');
    if (!['DOCUMENT_REQUIRED', 'IN_REVIEW'].includes(profile.kyc_status)) throw new HttpError(409, 'kyc_not_ready');
    if (!profile.full_name || !profile.dob) throw new HttpError(422, 'complete_profile_first');
    // Count the attempt before any parsing, so malformed uploads also use up attempts.
    if (profile.kyc_attempts >= MAX_ATTEMPTS) {
      guard('kyc_attempt_limit', userId, null, `attempts>=${MAX_ATTEMPTS}`);
      throw new HttpError(429, 'kyc_attempt_limit', { max_attempts: MAX_ATTEMPTS });
    }
    db.prepare('UPDATE profiles SET kyc_attempts = kyc_attempts + 1 WHERE user_id = ?').run(userId);

    const buf = decodeBase64Strict(body.content_base64);
    const { pages, text } = await readPdf(buf);
    if (text.replace(/\s+/g, '').length < MIN_TEXT_CHARS) {
      guard('kyc_pdf_no_text', userId, null, body.doc_type);
      throw new HttpError(422, 'pdf_has_no_text');
    }

    // Everything below is checked against this snapshot; the final write only succeeds if it is still current.
    const version = profile.kyc_version;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const checks = deterministicChecks(text, { docType: body.doc_type, pan: profile.pan, dob: profile.dob });
    let ai = null;
    let aiError = null;
    try {
      const reply = await aiChat(buildMessages(text, { docType: body.doc_type, fullName: profile.full_name, dob: profile.dob }), { json: true, maxTokens: 600 });
      ai = parseAiReply(reply?.text);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      aiError = err.message === 'content_filtered' ? 'kyc_content_filtered' : 'kyc_ai_unavailable';
    }
    // No await from here on: the reuse lookup and the conditional write run without interleaving.
    checks.document_reused = hashUsedElsewhere(sha256, userId);
    const decision = decide({ docType: body.doc_type, checks, ai, aiError });

    const docId = crypto.randomUUID();
    const now = Date.now();
    const result = {
      doc_type: body.doc_type,
      decision: decision.status,
      codes: decision.codes,
      checks,
      ai,
      ai_error: aiError,
      checked_at: now,
    };
    tx(() => {
      // A PAN, name or DOB change (or another upload) while we were checking makes this result stale.
      if (setKyc(userId, decision.status, decision.note, ' AND kyc_version = ?', version) === 0) {
        throw new HttpError(409, 'kyc_changed_during_check');
      }
      deleteDocuments(userId);
      // Only a document a human still has to look at keeps its bytes.
      const content = decision.status === 'IN_REVIEW' ? buf : Buffer.alloc(0);
      db.prepare(
        'INSERT INTO kyc_documents (id, user_id, doc_type, filename, size_bytes, pages, sha256, content, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(docId, userId, body.doc_type, safeFilename(body.filename), buf.length, pages, sha256, content, JSON.stringify(result), now);
      db.prepare('INSERT INTO kyc_document_hashes (user_id, sha256, created_at) VALUES (?, ?, ?)').run(userId, sha256, now);
    });
    for (const code of decision.codes) guard(code, userId, docId, body.doc_type);

    res.json({ ...out(getProfile(userId)), kyc_result: { status: decision.status, summary: decision.summary, issues: decision.issues } });
  });

  // ---- staff ------------------------------------------------------------------------------------
  app.get('/kyc/reviews', requireRole('admin', 'agent'), (_req, res) => {
    const rows = db.prepare("SELECT * FROM profiles WHERE kyc_status = 'IN_REVIEW' ORDER BY kyc_updated_at ASC LIMIT 200").all();
    res.json({ items: rows.map((r) => ({ ...out(r), document: documentMeta(r.user_id) })) });
  });

  // Least privilege: the PDF is only viewable while a human review is pending, and every view is recorded.
  app.get('/kyc/:userId/document', requireRole('admin', 'agent'), (req, res) => {
    const userId = validate(UserIdParam, req.params.userId);
    const profile = getProfile(userId);
    const doc = profile?.kyc_status === 'IN_REVIEW' ? latestDocument(userId, 'doc_type, filename, content') : null;
    if (!doc?.content?.length) throw new HttpError(404, 'document_not_found');
    guard('kyc_document_viewed', req.user.id, userId, doc.doc_type);
    res.set({
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="${safeFilename(doc.filename)}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    });
    res.send(Buffer.from(doc.content));
  });

  app.post('/kyc/:userId/decision', requireRole('admin', 'agent'), (req, res) => {
    const userId = validate(UserIdParam, req.params.userId);
    const { decision, note, document_id: documentId } = validate(KycDecisionIn, req.body);
    if (userId === req.user.id) throw new HttpError(403, 'cannot_decide_own_kyc');
    const profile = getProfile(userId);
    if (!profile) throw new HttpError(404, 'profile_not_found');
    if (profile.kyc_status !== 'IN_REVIEW') throw new HttpError(409, 'kyc_not_in_review');
    // The decision is about the document the reviewer looked at, not whatever was uploaded since.
    const doc = latestDocument(userId, 'id, result');
    if (!doc || doc.id !== documentId) throw new HttpError(409, 'document_changed');
    tx(() => {
      // Conditional on IN_REVIEW so two reviewers deciding at once cannot both win.
      if (setKyc(userId, decision === 'VERIFIED' ? 'VERIFIED' : 'DOCUMENT_REQUIRED', note, " AND kyc_status = 'IN_REVIEW'") === 0) {
        throw new HttpError(409, 'kyc_not_in_review');
      }
      const result = { ...JSON.parse(doc.result), review: { decision, by: req.user.id, role: req.user.role, at: Date.now() } };
      db.prepare('UPDATE kyc_documents SET result = ? WHERE id = ?').run(JSON.stringify(result), doc.id);
      purgeDocumentContent(doc.id);
    });
    res.json(out(getProfile(userId)));
  });

  app.get('/guardrails', requireRole('admin'), (_req, res) => res.json(guardrailSummary(db, 30, NAME)));

  app.get('/', requireRole('admin', 'agent'), (_req, res) => {
    res.json({ items: db.prepare('SELECT * FROM profiles ORDER BY updated_at DESC LIMIT 200').all().map(out) });
  });

  return finalizeApp(app, NAME);
}
