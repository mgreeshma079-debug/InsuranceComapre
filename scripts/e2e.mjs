// End-to-end smoke test across all microservices, through the gateway (like the browser).
// Requires `npm run dev` to be running.  Usage: npm run e2e
import crypto from 'node:crypto';
import { makePdf } from '../libs/node-common/testing.js';
import { panCardText, randomPan } from '../samples/kyc-test-pdfs/make.mjs';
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
const reg = await call('POST', '/auth/register', { body: { email, password: 'Secret1234', full_name: 'Asha Rao' }, expect: 201 });
const token = reg.access_token;
const agent = await login(env.AGENT_EMAIL, env.AGENT_PASSWORD);
const admin = await login(env.ADMIN_EMAIL, env.ADMIN_PASSWORD);

// 2. Browse + compare
await call('GET', '/catalog/categories');
const quotes = await call('POST', '/quotes', { token, body: { category: 'health', age: 34, members: 2, sum_insured: 1000000, city_tier: 1 }, expect: 201 });
const best = quotes.quotes[0];
console.log(`     cheapest: ${best.insurer} ${best.plan_name} INR ${best.total_premium}`);

// 3. KYC before buying: no KYC -> blocked; PAN + ID proof PDF (AI check, or an agent if the AI cannot clear it)
await call('POST', '/policies', { token, expect: 403, body: { quote_id: best.quote_id, nominee: { name: 'Ravi', relation: 'spouse' } } });
// A PAN can belong to one account only, so every run uses a fresh fictional PAN and a matching PAN-card PDF.
const pan = randomPan('R');
await call('PUT', '/users/me', { token, body: { full_name: 'Asha Rao', dob: '1992-08-15', city: 'Pune' } });
await call('POST', '/users/me/kyc', { token, body: { pan } });
const idProof = Buffer.from(makePdf(panCardText(pan, 'ASHA RAO', 'RAMESH RAO', '15/08/1992'))).toString('base64');
const kyc = await call('POST', '/users/me/kyc/document', { token, body: { doc_type: 'pan_card', filename: 'pan.pdf', content_base64: idProof } });
console.log(`     KYC after ID upload: ${kyc.kyc_status}`);
if (kyc.kyc_status === 'IN_REVIEW') { // e.g. no AI configured: an agent reviews the exact document on screen
  const item = (await call('GET', '/users/kyc/reviews', { token: agent })).items.find((p) => p.user_id === kyc.user_id);
  await call('POST', `/users/kyc/${kyc.user_id}/decision`, { token: agent, body: { decision: 'VERIFIED', note: 'Checked manually (e2e)', document_id: item.document.id } });
}

// 4. Buy: policy (pending) -> pay -> active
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

// 5. Claim -> agent approves -> admin settles; claims can never exceed the cover left on the policy
const claimBody = { policy_id: policy.id, claim_type: 'hospitalisation', incident_date: new Date().toISOString().slice(0, 10), claim_amount: 42500.5,
  description: 'Hospitalised for two nights with viral fever, bills and discharge summary attached.' };
const claim = await call('POST', '/claims', { token, expect: 201, body: claimBody });
await call('POST', '/claims', { token, expect: 422, body: { ...claimBody, claim_amount: active.sum_insured } });
await call('POST', `/claims/${claim.id}/decision`, { token: agent, body: { decision: 'APPROVED', approved_amount: 40000, note: 'Bills verified' } });
const settled = await call('POST', `/claims/${claim.id}/settle`, { token: admin });
console.log(`     claim ${settled.claim_number} ${settled.status} (fraud score ${settled.fraud_score})`);

// 6. Authorization checks across services
await call('POST', `/claims/${claim.id}/settle`, { token, expect: 403 });
const other = (await call('POST', '/auth/register', { body: { email: `x-${email}`, password: 'Secret1234', full_name: 'Other User' }, expect: 201 })).access_token;
await call('GET', `/policies/${policy.id}`, { token: other, expect: 404 });
await call('GET', '/policies', { expect: 401 });
await call('GET', '/policies', { token: `${token}x`, expect: 401 });

// 7. Guardrails: off-topic chat is refused; the event log is admin-only
const offTopic = await call('POST', '/rag/ask', { token, body: { question: 'Tell me a joke' } });
if (offTopic.blocked !== 'off_topic') { console.error('off-topic question was not blocked'); process.exit(1); }
await call('GET', '/claims/guardrails', { token: agent, expect: 403 });
const rails = await call('GET', '/claims/guardrails', { token: admin });
console.log(`     claims guardrail hits (30 days): ${rails.total}`);

// 8. Notifications fanned out by auth/policy/payment/claims services
const notes = await call('GET', '/notifications', { token });
console.log(`     ${notes.items.length} notifications: ${notes.items.map((n) => n.subject).reverse().join(' | ')}`);
console.log('\n\x1b[32mEnd-to-end flow passed across all 9 microservices.\x1b[0m');
