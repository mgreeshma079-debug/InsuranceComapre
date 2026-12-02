import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, CUSTOMER, CUSTOMER2, setupTestEnv, startTestApp } from '@insure/common/testing';

setupTestEnv();
const { createApp, maskPan } = await import('../src/app.js');
let api;
before(async () => { api = await startTestApp(createApp()); });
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
});

test('mass assignment of kyc_status is rejected', async () => {
  const r = await api.call('PUT', '/me', { user: CUSTOMER, body: { kyc_status: 'VERIFIED' } });
  assert.equal(r.status, 422);
});

test('KYC requires complete profile and returns masked PAN', async () => {
  const early = await api.call('POST', '/me/kyc', { user: CUSTOMER2, body: { pan: 'ABCDE1234F' } });
  assert.equal(early.status, 422);
  await api.call('PUT', '/me', { user: CUSTOMER, body: { dob: '1990-05-01' } });
  const r = await api.call('POST', '/me/kyc', { user: CUSTOMER, body: { pan: 'abcde1234f' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.kyc_status, 'VERIFIED');
  assert.equal(r.body.pan, 'ABXXXXX34F');
  assert.ok(!JSON.stringify(r.body).includes('ABCDE1234F'));
});

test('listing profiles is staff-only', async () => {
  assert.equal((await api.call('GET', '/', { user: CUSTOMER })).status, 403);
  assert.equal((await api.call('GET', '/', { user: ADMIN })).status, 200);
});

test('maskPan', () => assert.equal(maskPan('ABCDE1234F'), 'ABXXXXX34F'));
