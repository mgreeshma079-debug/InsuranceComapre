import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, CUSTOMER, CUSTOMER2, setupTestEnv, startTestApp } from '@insure/common/testing';

setupTestEnv();
const { createApp, maskPan } = await import('../src/app.js');
let api;
before(async () => { api = await startTestApp(createApp({ aiChat: async () => { throw new Error('AI must not be called here'); } })); });
after(() => api.close());

test('rejects requests without internal token', async () => {
  const r = await api.call('GET', '/me', { user: CUSTOMER, internal: false });
  assert.equal(r.status, 401);
});

test('profile is created lazily and is per-user', async () => {
  await api.call('PUT', '/me', { user: CUSTOMER, body: { full_name: 'Ravi Kumar', city: 'Pune' } });
  const mine = await api.call('GET', '/me', { user: CUSTOMER });
  const theirs = await api.call('GET', '/me', { user: CUSTOMER2 });
  assert.equal(mine.body.full_name, 'Ravi Kumar');
  assert.equal(theirs.body.full_name, null);
  assert.equal(mine.body.kyc_status, 'PENDING');
  assert.equal(mine.body.kyc_attempts, 0);
});

test('mass assignment of kyc_status is rejected', async () => {
  const r = await api.call('PUT', '/me', { user: CUSTOMER, body: { kyc_status: 'VERIFIED' } });
  assert.equal(r.status, 422);
});

test('PAN entry requires complete profile, returns masked PAN and asks for a document', async () => {
  const early = await api.call('POST', '/me/kyc', { user: CUSTOMER2, body: { pan: 'ABCDE1234F' } });
  assert.equal(early.status, 422);
  await api.call('PUT', '/me', { user: CUSTOMER, body: { dob: '1990-05-01' } });
  const r = await api.call('POST', '/me/kyc', { user: CUSTOMER, body: { pan: 'abcde1234f' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.kyc_status, 'DOCUMENT_REQUIRED');
  assert.ok(r.body.kyc_note);
  assert.equal(r.body.pan, 'XXXXXX234F');
  assert.ok(!JSON.stringify(r.body).includes('ABCDE1234F'));
  const me = await api.call('GET', '/me', { user: CUSTOMER });
  assert.equal(me.body.pan, 'XXXXXX234F');
  assert.ok(!JSON.stringify(me.body).includes('ABCDE1234F'));
});

test('PAN entry: invalid body and staff role are rejected', async () => {
  assert.equal((await api.call('POST', '/me/kyc', { user: CUSTOMER, body: { pan: 'NOTAPAN' } })).status, 422);
  assert.equal((await api.call('POST', '/me/kyc', { user: CUSTOMER, body: { pan: 'ABCDE1234F', kyc_status: 'VERIFIED' } })).status, 422);
  assert.equal((await api.call('POST', '/me/kyc', { user: ADMIN, body: { pan: 'ABCDE1234F' } })).status, 403);
  assert.equal((await api.call('POST', '/me/kyc', { body: { pan: 'ABCDE1234F' } })).status, 401);
});

test('listing profiles is staff-only', async () => {
  assert.equal((await api.call('GET', '/', { user: CUSTOMER })).status, 403);
  assert.equal((await api.call('GET', '/', { user: ADMIN })).status, 200);
});

test('maskPan shows only the last 4 characters', () => {
  assert.equal(maskPan('ABCDE1234F'), 'XXXXXX234F');
  assert.equal(maskPan(null), null);
  assert.equal(maskPan('ABC'), 'ABC'.slice(-4));
});

test('PAN already linked to another account -> 409 pan_in_use (no internal token -> 401)', async () => {
  const other = { id: 'u-customer-3', email: 'c3@example.com', role: 'customer' };
  await api.call('PUT', '/me', { user: other, body: { full_name: 'Other Person', dob: '1991-01-01' } });
  const r = await api.call('POST', '/me/kyc', { user: other, body: { pan: 'ABCDE1234F' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'pan_in_use');
  assert.equal((await api.call('POST', '/me/kyc', { user: other, body: { pan: 'ABCDE1234F' }, internal: false })).status, 401);
  // Re-submitting your own PAN is fine.
  assert.equal((await api.call('POST', '/me/kyc', { user: CUSTOMER, body: { pan: 'ABCDE1234F' } })).status, 200);
});
