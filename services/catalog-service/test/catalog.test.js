import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, CUSTOMER, setupTestEnv, startTestApp } from '@insure/common/testing';

setupTestEnv();
const { createApp } = await import('../src/app.js');
let api;
before(async () => { api = await startTestApp(createApp()); });
after(() => api.close());

test('lists seeded plans by category', async () => {
  const r = await api.call('GET', '/plans?category=health');
  assert.equal(r.status, 200);
  assert.ok(r.body.items.length >= 3);
  assert.ok(r.body.items.every((p) => p.category === 'health' && Array.isArray(p.features)));
});

test('rejects unknown category (no SQL injection surface)', async () => {
  const r = await api.call('GET', "/plans?category=health' OR 1=1--");
  assert.equal(r.status, 422);
});

test('creating plans is admin-only', async () => {
  const plan = { id: 'hlt-test-plan', category: 'health', insurer: 'Test Co', name: 'Test', base_rate: 700, features: [] };
  assert.equal((await api.call('POST', '/plans', { user: CUSTOMER, body: plan })).status, 403);
  assert.equal((await api.call('POST', '/plans', { body: plan })).status, 401);
  const r = await api.call('POST', '/plans', { user: ADMIN, body: plan });
  assert.equal(r.status, 201);
  assert.equal((await api.call('POST', '/plans', { user: ADMIN, body: plan })).status, 409);
});

test('deactivated plans are hidden', async () => {
  await api.call('PATCH', '/plans/mtr-delta-value/active', { user: ADMIN, body: { active: false } });
  const r = await api.call('GET', '/plans?category=motor');
  assert.ok(!r.body.items.some((p) => p.id === 'mtr-delta-value'));
});
