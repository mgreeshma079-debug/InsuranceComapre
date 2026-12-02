import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { CUSTOMER, CUSTOMER2, setupTestEnv, startTestApp } from '@insure/common/testing';
import { HttpError } from '@insure/common';

setupTestEnv();
const { createApp } = await import('../src/app.js');
const { luhnValid, expiryValid } = await import('../src/card.js');

const policies = new Map();
const activated = [];
const deps = {
  getPolicy: async (id, user) => {
    const p = policies.get(id);
    if (!p || p.user_id !== user.id) throw new HttpError(404, 'policy_not_found');
    return p;
  },
  activatePolicy: async (id, paymentId) => {
    activated.push({ id, paymentId });
    policies.get(id).status = 'ACTIVE';
  },
  notify: async () => null,
};

const newPolicy = (owner = CUSTOMER.id) => {
  const id = crypto.randomUUID();
  policies.set(id, { id, user_id: owner, status: 'PENDING_PAYMENT', premium: 15234.5, policy_number: 'IC-T' });
  return id;
};
const CARD = { number: '4111 1111 1111 1111', expiry: '12/39', cvv: '123', holder: 'Ravi Kumar' };
const key = () => `idem_${crypto.randomUUID().slice(0, 12)}`;

let api;
before(async () => { api = await startTestApp(createApp(deps)); });
after(() => api.close());

test('card helpers', () => {
  assert.ok(luhnValid('4111111111111111'));
  assert.ok(!luhnValid('4111111111111112'));
  assert.ok(!expiryValid('01/20'));
  assert.ok(expiryValid('12/39'));
});

test('charges server-side premium, stores only last4, activates policy', async () => {
  const pid = newPolicy();
  const r = await api.call('POST', '/payments', { user: CUSTOMER, headers: { 'idempotency-key': key() }, body: { policy_id: pid, card: CARD } });
  assert.equal(r.status, 201);
  assert.equal(r.body.amount, 15234.5);
  assert.equal(r.body.card_last4, '1111');
  assert.equal(r.body.status, 'CAPTURED');
  assert.ok(!JSON.stringify(r.body).includes('4111111111111111'));
  assert.ok(!('cvv' in r.body));
  assert.equal(activated.at(-1).id, pid);
});

test('client-supplied amount is rejected', async () => {
  const r = await api.call('POST', '/payments', { user: CUSTOMER, headers: { 'idempotency-key': key() }, body: { policy_id: newPolicy(), card: CARD, amount: 1 } });
  assert.equal(r.status, 422);
});

test('idempotent replay returns the same payment and does not double charge', async () => {
  const pid = newPolicy();
  const k = key();
  const a = await api.call('POST', '/payments', { user: CUSTOMER, headers: { 'idempotency-key': k }, body: { policy_id: pid, card: CARD } });
  const b = await api.call('POST', '/payments', { user: CUSTOMER, headers: { 'idempotency-key': k }, body: { policy_id: pid, card: CARD } });
  assert.equal(a.body.id, b.body.id);
  const c = await api.call('POST', '/payments', { user: CUSTOMER, headers: { 'idempotency-key': key() }, body: { policy_id: pid, card: CARD } });
  assert.equal(c.status, 409);
});

test('cannot pay for another user policy', async () => {
  const r = await api.call('POST', '/payments', { user: CUSTOMER2, headers: { 'idempotency-key': key() }, body: { policy_id: newPolicy(), card: CARD } });
  assert.equal(r.status, 404);
});

test('declined card returns 402 and policy stays pending', async () => {
  const pid = newPolicy();
  const r = await api.call('POST', '/payments', {
    user: CUSTOMER, headers: { 'idempotency-key': key() }, body: { policy_id: pid, card: { ...CARD, number: '4000000000000002' } },
  });
  assert.equal(r.status, 402);
  assert.equal(policies.get(pid).status, 'PENDING_PAYMENT');
});

test('missing idempotency key', async () => {
  const r = await api.call('POST', '/payments', { user: CUSTOMER, body: { policy_id: newPolicy(), card: CARD } });
  assert.equal(r.status, 400);
});

test('payments list is per user', async () => {
  const mine = await api.call('GET', '/payments', { user: CUSTOMER2 });
  assert.ok(mine.body.items.every((p) => p.user_id === CUSTOMER2.id));
});
