import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

process.env.LOG_SILENT = '1';
const { createApp } = await import('../src/app.js');

const listen = (app) => new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });

let upstream, gateway, base, privateKey, attackerKey, lastHeaders;

before(async () => {
  const kp = await generateKeyPair('RS256');
  privateKey = kp.privateKey;
  attackerKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256' };

  const up = express();
  up.use((req, res) => { lastHeaders = req.headers; res.json({ path: req.url }); });
  upstream = await listen(up);
  const target = `http://127.0.0.1:${upstream.address().port}`;

  const app = createApp({
    internalToken: 'gw-test-token',
    jwks: createLocalJWKSet({ keys: [jwk] }),
    rateLimits: false,
    routes: [
      { prefix: '/api/catalog', target, auth: 'optional' },
      { prefix: '/api/policies', target, auth: 'required', rewrite: '/policies' },
    ],
  });
  gateway = await listen(app);
  base = `http://127.0.0.1:${gateway.address().port}`;
});

after(() => { upstream.close(); gateway.close(); });

const token = (claims = {}, key = privateKey, opts = {}) =>
  new SignJWT({ email: 'a@b.co', role: 'customer', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('user-1')
    .setIssuer(opts.iss || 'insure-auth')
    .setAudience('insure-api')
    .setIssuedAt()
    .setExpirationTime(opts.exp || '5m')
    .sign(key);

test('public route forwards internal token but no identity', async () => {
  const r = await fetch(`${base}/api/catalog/plans`);
  assert.equal(r.status, 200);
  assert.equal(lastHeaders['x-internal-token'], 'gw-test-token');
  assert.equal(lastHeaders['x-user-id'], undefined);
});

test('spoofed identity / internal headers are stripped', async () => {
  await fetch(`${base}/api/catalog/plans`, { headers: { 'x-user-id': 'admin', 'x-user-role': 'admin', 'x-internal-token': 'guess' } });
  assert.equal(lastHeaders['x-user-id'], undefined);
  assert.equal(lastHeaders['x-user-role'], undefined);
  assert.equal(lastHeaders['x-internal-token'], 'gw-test-token');
});

test('protected route requires a token', async () => {
  assert.equal((await fetch(`${base}/api/policies`)).status, 401);
});

test('valid token -> identity headers + path rewrite, raw token not forwarded', async () => {
  const r = await fetch(`${base}/api/policies/abc?x=1`, { headers: { authorization: `Bearer ${await token()}` } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).path, '/policies/abc?x=1');
  assert.equal(lastHeaders['x-user-id'], 'user-1');
  assert.equal(lastHeaders['x-user-role'], 'customer');
  assert.equal(lastHeaders.authorization, undefined);
});

test('forged, expired, wrong-issuer and service-role tokens are rejected', async () => {
  const bad = [
    await token({}, attackerKey),
    await token({}, privateKey, { exp: Math.floor(Date.now() / 1000) - 60 }),
    await token({}, privateKey, { iss: 'evil' }),
    await token({ role: 'service' }),
    'not.a.jwt',
  ];
  for (const t of bad) {
    const r = await fetch(`${base}/api/policies`, { headers: { authorization: `Bearer ${t}` } });
    assert.equal(r.status, 401, `token should be rejected: ${t.slice(0, 20)}`);
  }
});

test('alg=none token rejected', async () => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const none = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: 'x', role: 'admin', iss: 'insure-auth', aud: 'insure-api', exp: 9999999999 })}.`;
  assert.equal((await fetch(`${base}/api/policies`, { headers: { authorization: `Bearer ${none}` } })).status, 401);
});

test('AI claim endpoints are rate limited, including percent-encoded paths', async () => {
  const lim = createApp({
    internalToken: 'gw-test-token',
    jwks: createLocalJWKSet({ keys: [] }),
    rateLimits: true,
    routes: [{ prefix: '/api/claims', target: `http://127.0.0.1:${upstream.address().port}`, auth: 'optional', rewrite: '/claims' }],
  });
  const srv = await listen(lim);
  const url = `http://127.0.0.1:${srv.address().port}/api/claims/drafts/abc%2Fassess`;
  try {
    const codes = [];
    for (let i = 0; i < 21; i += 1) codes.push((await fetch(url, { method: 'POST' })).status);
    assert.ok(codes.slice(0, 20).every((c) => c !== 429));
    assert.equal(codes[20], 429);
    // reads are not limited by the AI limiter
    assert.notEqual((await fetch(`http://127.0.0.1:${srv.address().port}/api/claims/drafts/abc`)).status, 429);
  } finally { srv.close(); }
});
