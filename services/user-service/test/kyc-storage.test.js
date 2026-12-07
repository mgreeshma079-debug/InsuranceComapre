// Storage-level checks for document KYC (data minimisation, hash retention, nothing stored on a 409 race).
// Uses a temp DB file so the test can inspect rows the API never returns.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ADMIN, makePdf, setupTestEnv, startTestApp } from '@insure/common/testing';

setupTestEnv();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-svc-kyc-'));
const file = path.join(dir, 'db.sqlite');
process.env.DB_PATH = file;
const { createApp } = await import('../src/app.js');

const ai = { gate: null, calls: 0 };
const reply = { document_type: 'pan_card', is_identity_document: true, name_on_document: 'ASHA RAO', name_matches: true, dob_on_document: '15/08/1992', issues: [], summary: 'ok' };
async function fakeChat() {
  ai.calls += 1;
  if (ai.gate) await ai.gate;
  return { text: JSON.stringify(reply), usage: {} };
}

let api;
let db;
before(async () => {
  api = await startTestApp(createApp({ aiChat: fakeChat }));
  process.env.DB_PATH = ':memory:';
  db = new DatabaseSync(file, { readOnly: true });
});
after(async () => {
  db.close();
  await api.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the WAL file */ }
});

let seq = 0;
async function customer() {
  seq += 1;
  const user = { id: `u-store-${seq}`, email: `s${seq}@example.com`, role: 'customer', pan: `STORE${String(seq).padStart(4, '0')}K` };
  await api.call('PUT', '/me', { user, body: { full_name: 'Asha Rao', dob: '1992-08-15' } });
  assert.equal((await api.call('POST', '/me/kyc', { user, body: { pan: user.pan } })).status, 200);
  return user;
}
const card = (pan, dob = 'Date of Birth: 15/08/1992') => makePdf(`INCOME TAX DEPARTMENT\nPermanent Account Number Card\n${pan}\nName: ASHA RAO\n${dob}`);
const upload = (user, pdf) => api.call('POST', '/me/kyc/document', { user, body: { doc_type: 'pan_card', filename: 'pan.pdf', content_base64: pdf.toString('base64') } });
const docRow = (userId) => db.prepare('SELECT id, length(content) AS bytes, size_bytes, result FROM kyc_documents WHERE user_id = ?').get(userId);
const hashes = (userId) => db.prepare('SELECT sha256 FROM kyc_document_hashes WHERE user_id = ?').all(userId).map((r) => r.sha256);

test('automatic VERIFIED stores no PDF bytes, but keeps the result and the hash', async () => {
  const user = await customer();
  assert.equal((await upload(user, card(user.pan))).body.kyc_status, 'VERIFIED');
  const row = docRow(user.id);
  assert.equal(row.bytes, 0);
  assert.ok(row.size_bytes > 0);
  assert.equal(JSON.parse(row.result).decision, 'VERIFIED');
  assert.equal(hashes(user.id).length, 1);
});

test('IN_REVIEW keeps the bytes; a staff decision purges them; the review result is kept', async () => {
  for (const decision of ['VERIFIED', 'REJECTED']) {
    const user = await customer();
    assert.equal((await upload(user, card(user.pan, 'Signature'))).body.kyc_status, 'IN_REVIEW');
    const pending = docRow(user.id);
    assert.ok(pending.bytes > 0);
    const r = await api.call('POST', `/kyc/${user.id}/decision`, { user: ADMIN, body: { decision, note: 'Checked by staff.', document_id: pending.id } });
    assert.equal(r.status, 200);
    const decided = docRow(user.id);
    assert.equal(decided.bytes, 0, `${decision} must purge the PDF`);
    assert.equal(JSON.parse(decided.result).review.decision, decision);
    assert.equal(hashes(user.id).length, 1);
  }
});

test('hash survives the document row being deleted (PAN change)', async () => {
  const user = await customer();
  await upload(user, card(user.pan));
  const [h] = hashes(user.id);
  assert.ok(h);
  assert.equal((await api.call('POST', '/me/kyc', { user, body: { pan: 'HASHK0001Z' } })).status, 200);
  assert.equal(docRow(user.id), undefined);
  assert.deepEqual(hashes(user.id), [h]);
});

test('kyc_changed_during_check stores neither the document nor its hash', async () => {
  const user = await customer();
  let release;
  ai.gate = new Promise((r) => { release = r; });
  const start = ai.calls;
  const pending = upload(user, card(user.pan));
  for (let i = 0; i < 500 && ai.calls === start; i += 1) await new Promise((r) => setTimeout(r, 10));
  await api.call('PUT', '/me', { user, body: { dob: '1990-01-01' } });
  release();
  ai.gate = null;
  const r = await pending;
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'kyc_changed_during_check');
  assert.equal(docRow(user.id), undefined);
  assert.deepEqual(hashes(user.id), []);
});
