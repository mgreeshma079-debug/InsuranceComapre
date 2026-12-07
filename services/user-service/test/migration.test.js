// Existing databases (pre document-KYC schema) are migrated in place; VERIFIED profiles are grandfathered.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CUSTOMER, CUSTOMER2, setupTestEnv, startTestApp } from '@insure/common/testing';

setupTestEnv();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'user-svc-'));
const file = path.join(dir, 'db.sqlite');
const legacy = new DatabaseSync(file);
legacy.exec(`CREATE TABLE profiles (user_id TEXT PRIMARY KEY, email TEXT NOT NULL, full_name TEXT, phone TEXT, dob TEXT, gender TEXT,
  address TEXT, city TEXT, pincode TEXT, pan TEXT, kyc_status TEXT NOT NULL DEFAULT 'PENDING', updated_at INTEGER NOT NULL);`);
const insert = legacy.prepare("INSERT INTO profiles (user_id, email, full_name, dob, pan, kyc_status, updated_at) VALUES (?, ?, 'Old User', '1985-01-01', 'ABCDE1234F', 'VERIFIED', 1)");
insert.run(CUSTOMER.id, CUSTOMER.email);
// Legacy data may already hold the same PAN twice: the migration must not fail on it.
insert.run(CUSTOMER2.id, CUSTOMER2.email);
legacy.close();

process.env.DB_PATH = file;
const { createApp } = await import('../src/app.js');
const api = await startTestApp(createApp({ aiChat: async () => { throw new Error('unused'); } }));
process.env.DB_PATH = ':memory:';
after(async () => {
  await api.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the WAL file */ }
});

test('legacy VERIFIED profile stays VERIFIED and gains the new columns', async () => {
  const r = await api.call('GET', '/me', { user: CUSTOMER });
  assert.equal(r.status, 200);
  assert.equal(r.body.kyc_status, 'VERIFIED');
  assert.equal(r.body.pan, 'XXXXXX234F');
  assert.equal(r.body.kyc_attempts, 0);
  assert.ok('kyc_note' in r.body && 'kyc_updated_at' in r.body);
  assert.ok(!('kyc_version' in r.body), 'internal concurrency token is not exposed');
  assert.equal((await api.call('GET', '/me', { user: CUSTOMER2 })).body.kyc_status, 'VERIFIED');
});

test('migration adds kyc_version, the hash table and a non-unique PAN index', () => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const cols = db.prepare('PRAGMA table_info(profiles)').all();
    const version = cols.find((c) => c.name === 'kyc_version');
    assert.ok(version);
    assert.equal(version.notnull, 1);
    assert.equal(db.prepare('SELECT kyc_version FROM profiles WHERE user_id = ?').get(CUSTOMER.id).kyc_version, 0);
    const idx = db.prepare("SELECT name, \"unique\" AS u FROM pragma_index_list('profiles') WHERE name = 'idx_profiles_pan'").get();
    assert.ok(idx, 'PAN index exists');
    assert.equal(idx.u, 0, 'PAN index must not be UNIQUE');
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kyc_document_hashes'").get());
  } finally {
    db.close();
  }
});
