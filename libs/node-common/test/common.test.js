// Unit tests for @insure/common helpers: azureChat (stubbed fetch, no network), guardrails, PDF builder.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { aiConfigured, azureChat, GUARDRAIL_SCHEMA, guardrailSummary, recordGuardrail } from '../index.js';

const AZ = ['AZURE_AI_ENDPOINT', 'AZURE_AI_API_KEY', 'AZURE_AI_CHAT_DEPLOYMENT', 'AZURE_AI_API_STYLE', 'AZURE_AI_API_VERSION', 'AZURE_AI_MAX_TOKENS_PARAM', 'AZURE_AI_TEMPERATURE'];
process.env.LOG_SILENT = '1';

function configure(extra = {}) {
  for (const k of AZ) delete process.env[k];
  Object.assign(process.env, {
    AZURE_AI_ENDPOINT: 'https://example-resource.openai.azure.com/some/portal/path?x=1',
    AZURE_AI_API_KEY: 'dummy-test-value',
    AZURE_AI_CHAT_DEPLOYMENT: 'chat-dep',
    ...extra,
  });
}

function stubFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  fn.calls = calls;
  return fn;
}
const ok = (content = '{"a":1}', extra = {}) => ({ body: { choices: [{ message: { content }, finish_reason: 'stop', ...extra }], usage: { total_tokens: 5 } } });
const msgs = [{ role: 'user', content: 'hi' }];

beforeEach(() => configure());

test('not configured -> 503 ai_not_configured', async () => {
  for (const k of AZ) delete process.env[k];
  assert.equal(aiConfigured(), false);
  await assert.rejects(azureChat(msgs, { fetchImpl: stubFetch([]) }), (e) => e.status === 503 && e.message === 'ai_not_configured');
});

test('deployments style URL, api-key header, max_completion_tokens, no temperature', async () => {
  const f = stubFetch([ok(' hello ')]);
  const r = await azureChat(msgs, { maxTokens: 123, fetchImpl: f });
  assert.deepEqual(r, { text: 'hello', usage: { total_tokens: 5 } });
  assert.equal(f.calls[0].url, 'https://example-resource.openai.azure.com/openai/deployments/chat-dep/chat/completions?api-version=2024-10-21');
  assert.equal(f.calls[0].init.headers['api-key'], 'dummy-test-value');
  assert.equal(f.calls[0].body.max_completion_tokens, 123);
  assert.ok(!('model' in f.calls[0].body) && !('temperature' in f.calls[0].body));
});

test('v1 and models styles carry the model; models defaults to max_tokens and preview api-version', async () => {
  configure({ AZURE_AI_API_STYLE: 'v1', AZURE_AI_TEMPERATURE: '0.2' });
  let f = stubFetch([ok()]);
  await azureChat(msgs, { fetchImpl: f });
  assert.equal(f.calls[0].url, 'https://example-resource.openai.azure.com/openai/v1/chat/completions');
  assert.equal(f.calls[0].body.model, 'chat-dep');
  assert.equal(f.calls[0].body.temperature, 0.2);
  configure({ AZURE_AI_API_STYLE: 'models' });
  f = stubFetch([ok()]);
  await azureChat(msgs, { fetchImpl: f });
  assert.equal(f.calls[0].url, 'https://example-resource.openai.azure.com/models/chat/completions?api-version=2024-05-01-preview');
  assert.equal(f.calls[0].body.max_tokens, 600);
});

test('json mode sends response_format and retries once without it on a plain 400', async () => {
  const f = stubFetch([{ status: 400, body: { error: { code: 'unsupported_parameter' } } }, ok()]);
  await azureChat(msgs, { json: true, fetchImpl: f, retryDelayMs: 0 });
  assert.deepEqual(f.calls[0].body.response_format, { type: 'json_object' });
  assert.ok(!('response_format' in f.calls[1].body));
});

test('content filter -> 422 content_filtered (400 body or finish_reason)', async () => {
  const f = stubFetch([{ status: 400, body: { error: { code: 'content_filter' } } }]);
  await assert.rejects(azureChat(msgs, { json: true, fetchImpl: f }), (e) => e.status === 422 && e.message === 'content_filtered');
  assert.equal(f.calls.length, 1);
  const g = stubFetch([ok('', { finish_reason: 'content_filter' })]);
  await assert.rejects(azureChat(msgs, { fetchImpl: g }), (e) => e.message === 'content_filtered');
});

test('one retry on 429/5xx/network, then 503 ai_unavailable', async () => {
  let f = stubFetch([{ status: 503, body: {} }, ok()]);
  await azureChat(msgs, { fetchImpl: f, retryDelayMs: 0 });
  assert.equal(f.calls.length, 2);
  f = stubFetch([new TypeError('network'), { status: 429, body: {} }]);
  await assert.rejects(azureChat(msgs, { fetchImpl: f, retryDelayMs: 0 }), (e) => e.status === 503 && e.message === 'ai_unavailable');
  assert.equal(f.calls.length, 2);
  f = stubFetch([{ status: 401, body: {} }]);
  await assert.rejects(azureChat(msgs, { fetchImpl: f, retryDelayMs: 0 }), (e) => e.message === 'ai_unavailable');
  assert.equal(f.calls.length, 1);
});

test('guardrail summary shape', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(GUARDRAIL_SCHEMA);
  recordGuardrail(db, 'svc-a', 'rule_x', { userId: 'u1', ref: 'r1', detail: 'code' });
  recordGuardrail(db, 'svc-a', 'rule_x', {});
  recordGuardrail(db, 'svc-a', 'rule_y', { severity: 'block' });
  recordGuardrail(db, 'svc-b', 'rule_z', { severity: 'info' });
  assert.throws(() => db.prepare("INSERT INTO guardrail_events VALUES ('x','s','r','fatal',NULL,NULL,NULL,1)").run());
  const s = guardrailSummary(db, 30, 'svc-a');
  assert.equal(s.service, 'svc-a');
  assert.equal(s.since_days, 30);
  assert.equal(s.total, 3);
  assert.deepEqual(s.by_rule[0], { rule: 'rule_x', severity: 'warn', count: 2 });
  assert.equal(s.recent.length, 3);
  assert.deepEqual(Object.keys(s.recent[0]).sort(), ['created_at', 'detail', 'ref', 'rule', 'severity']);
  assert.equal(guardrailSummary(db).total, 4);
});
