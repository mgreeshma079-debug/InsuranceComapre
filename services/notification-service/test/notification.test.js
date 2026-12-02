import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { CUSTOMER, CUSTOMER2, SERVICE, setupTestEnv, startTestApp } from '@insure/common/testing';

setupTestEnv();
const { createApp } = await import('../src/app.js');
const sent = [];
let api;
before(async () => { api = await startTestApp(createApp({ channel: { send: (n) => sent.push(n) } })); });
after(() => api.close());

test('services can notify; users cannot', async () => {
  const body = { user_id: CUSTOMER.id, subject: 'Hi', body: 'Policy issued' };
  assert.equal((await api.call('POST', '/notifications', { user: CUSTOMER2, body })).status, 403);
  assert.equal((await api.call('POST', '/notifications', { user: SERVICE, body })).status, 201);
  assert.equal(sent.length, 1);
});

test('users only see and mark their own notifications', async () => {
  const mine = await api.call('GET', '/notifications', { user: CUSTOMER });
  assert.equal(mine.body.unread, 1);
  const id = mine.body.items[0].id;
  assert.equal((await api.call('POST', `/notifications/${id}/read`, { user: CUSTOMER2 })).status, 404);
  assert.equal((await api.call('POST', `/notifications/${id}/read`, { user: CUSTOMER })).status, 200);
  assert.equal((await api.call('GET', '/notifications', { user: CUSTOMER2 })).body.items.length, 0);
});
