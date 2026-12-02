// End-to-end smoke test across all microservices, through the gateway (like the browser).
// Requires `npm run dev` to be running.  Usage: npm run e2e
import crypto from 'node:crypto';
import { loadEnv } from './lib.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:5173/api';
const env = loadEnv();
let step = 0;

async function call(method, path, { token, body, headers = {}, expect } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  const ok = expect ? res.status === expect : res.ok;
  console.log(`${String(++step).padStart(2)}. ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${method} ${path} -> ${res.status}`);
  if (!ok) {
    console.error(JSON.stringify(data, null, 2));
    process.exit(1);
  }
  return data;
}

const login = async (email, password) => (await call('POST', '/auth/login', { body: { email, password } })).access_token;

// 1. Customer signs up
const email = `e2e-${crypto.randomUUID().slice(0, 8)}@example.com`;
const reg = await call('POST', '/auth/register', { body: { email, password: 'Secret1234', full_name: 'E2E Customer' }, expect: 201 });
const token = reg.access_token;

// 2. Browse + compare
await call('GET', '/catalog/categories');
const quotes = await call('POST', '/quotes', { token, body: { category: 'health', age: 34, members: 2, sum_insured: 1000000, city_tier: 1 }, expect: 201 });
const best = quotes.quotes[0];
console.log(`     cheapest: ${best.insurer} ${best.plan_name} INR ${best.total_premium}`);

// 3. Buy: policy (pending) -> pay -> active
const policy = await call('POST', '/policies', { token, body: { quote_id: best.quote_id, nominee: { name: 'Asha', relation: 'spouse' } }, expect: 201 });
await call('POST', '/payments', {
  token, expect: 402, headers: { 'idempotency-key': crypto.randomUUID().replaceAll('-', '') },
  body: { policy_id: policy.id, card: { number: '4000000000000002', expiry: '12/39', cvv: '123', holder: 'E2E' } },
});
const pay = await call('POST', '/payments', {
  token, expect: 201, headers: { 'idempotency-key': crypto.randomUUID().replaceAll('-', '') },
  body: { policy_id: policy.id, card: { number: '4111111111111111', expiry: '12/39', cvv: '123', holder: 'E2E' } },
});
const active = await call('GET', `/policies/${policy.id}`, { token });
console.log(`     policy ${active.policy_number} ${active.status}, paid ${pay.amount} with ${pay.card_brand} ****${pay.card_last4}`);

// 4. Profile + KYC
await call('PUT', '/users/me', { token, body: { full_name: 'E2E Customer', dob: '1991-04-12', city: 'Pune' } });
await call('POST', '/users/me/kyc', { token, body: { pan: 'ABCDE1234F' } });

// 5. Claim -> agent approves -> admin settles
const claim = await call('POST', '/claims', {
  token, expect: 201,
  body: { policy_id: policy.id, claim_type: 'hospitalisation', incident_date: new Date().toISOString().slice(0, 10), claim_amount: 42500.5,
    description: 'Hospitalised for two nights with viral fever, bills and discharge summary attached.' },
});
const agent = await login(env.AGENT_EMAIL, env.AGENT_PASSWORD);
const admin = await login(env.ADMIN_EMAIL, env.ADMIN_PASSWORD);
await call('POST', `/claims/${claim.id}/decision`, { token: agent, body: { decision: 'APPROVED', approved_amount: 40000, note: 'Bills verified' } });
const settled = await call('POST', `/claims/${claim.id}/settle`, { token: admin });
console.log(`     claim ${settled.claim_number} ${settled.status} (fraud score ${settled.fraud_score})`);

// 6. Authorization checks across services
await call('POST', `/claims/${claim.id}/settle`, { token, expect: 403 });
const other = (await call('POST', '/auth/register', { body: { email: `x-${email}`, password: 'Secret1234', full_name: 'Other User' }, expect: 201 })).access_token;
await call('GET', `/policies/${policy.id}`, { token: other, expect: 404 });
await call('GET', '/policies', { expect: 401 });
await call('GET', '/policies', { token: `${token}x`, expect: 401 });

// 7. Notifications fanned out by auth/policy/payment/claims services
const notes = await call('GET', '/notifications', { token });
console.log(`     ${notes.items.length} notifications: ${notes.items.map((n) => n.subject).reverse().join(' | ')}`);
console.log('\n\x1b[32mEnd-to-end flow passed across all 9 microservices.\x1b[0m');
