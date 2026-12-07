// api-gateway: the ONLY browser-facing entry point.
// AuthN happens here (RS256 JWT via auth-service JWKS). AuthZ happens in each owning service.
import cors from 'cors';
import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { log } from '@insure/common';

const NAME = 'api-gateway';
const env = (k, d) => process.env[k] || d;

export const ROUTES = [
  // auth: 'public' = no token needed, 'optional' = identity forwarded if present, 'required' = 401 without token
  { prefix: '/api/auth', target: env('AUTH_URL', 'http://127.0.0.1:8001'), auth: 'optional' },
  { prefix: '/api/catalog', target: env('CATALOG_URL', 'http://127.0.0.1:8102'), auth: 'optional' },
  { prefix: '/api/quotes', target: env('QUOTE_URL', 'http://127.0.0.1:8002'), auth: 'optional', rewrite: '/quotes' },
  { prefix: '/api/users', target: env('USER_URL', 'http://127.0.0.1:8101'), auth: 'required' },
  { prefix: '/api/policies', target: env('POLICY_URL', 'http://127.0.0.1:8003'), auth: 'required', rewrite: '/policies' },
  { prefix: '/api/payments', target: env('PAYMENT_URL', 'http://127.0.0.1:8103'), auth: 'required', rewrite: '/payments' },
  // Longer timeout: the AI claim assistant analyses uploaded PDFs and pre-assesses claims on Azure AI Foundry.
  { prefix: '/api/claims', target: env('CLAIMS_URL', 'http://127.0.0.1:8004'), auth: 'required', rewrite: '/claims', timeoutMs: 90_000 },
  { prefix: '/api/notifications', target: env('NOTIFICATION_URL', 'http://127.0.0.1:8104'), auth: 'required', rewrite: '/notifications' },
  // RAG assistant: anonymous users may ask about plans; identity is forwarded when present (needed for "my policy").
  // LLM + embedding calls are slower than CRUD, hence the longer proxy timeout.
  { prefix: '/api/rag', target: env('RAG_URL', 'http://127.0.0.1:8005'), auth: 'optional', timeoutMs: 90_000 },
];

// Headers that only the gateway may set. Anything the client sends with these names is dropped.
const TRUSTED_HEADERS = ['x-user-id', 'x-user-email', 'x-user-role', 'x-internal-token'];
const USER_ROLES = new Set(['customer', 'agent', 'admin']);

/** '/' -> '/claims', '/?status=X' -> '/claims?status=X', '/abc' -> '/claims/abc' */
export function rewritePath(root, p) {
  if (p === '/') return root;
  if (p.startsWith('/?')) return root + p.slice(1);
  return root + p;
}

export function createApp({ routes = ROUTES, jwks, internalToken = process.env.INTERNAL_SERVICE_TOKEN, rateLimits = true } = {}) {
  if (!internalToken) throw new Error('INTERNAL_SERVICE_TOKEN is not set');
  const issuer = env('JWT_ISSUER', 'insure-auth');
  const audience = env('JWT_AUDIENCE', 'insure-api');
  const keySet = jwks || createRemoteJWKSet(new URL(`${env('AUTH_URL', 'http://127.0.0.1:8001')}/.well-known/jwks.json`), { cooldownDuration: 30_000 });
  const allowedOrigins = env('FRONTEND_ORIGIN', 'http://localhost:5173').split(',');

  const app = express();
  app.disable('x-powered-by');
  // Behind the frontend's nginx (docker compose) every request arrives from the proxy's IP. TRUST_PROXY=1 makes
  // req.ip the real client (the last X-Forwarded-For hop), so rate limits stay per client. Unset in native dev.
  if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
  app.use(helmet());
  app.use(cors({ origin: allowedOrigins, credentials: true, allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-request-id'] }));
  app.use((req, res, next) => {
    req.id = /^[\w-]{8,64}$/.test(req.get('x-request-id') || '') ? req.get('x-request-id') : crypto.randomUUID();
    req.headers['x-request-id'] = req.id;
    res.set('x-request-id', req.id);
    const start = Date.now();
    res.on('finish', () => log(NAME, 'info', 'request', { method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Date.now() - start, requestId: req.id, userId: req.headers['x-user-id'] }));
    next();
  });

  if (rateLimits) {
    app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'rate_limited' } }));
    // Brute-force protection on credential endpoints (auth-service also locks accounts after 5 failures).
    app.use(['/api/auth/login', '/api/auth/register'], rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'rate_limited' } }));
    // Each RAG question costs Azure AI tokens: cap per client to protect the budget.
    app.use('/api/rag/ask', rateLimit({ windowMs: 60_000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'rate_limited' } }));
    // Claim document analysis and assessment spend AI tokens. Every POST under the drafts prefix counts. Matching on the
    // sub-path would let percent-encoded variants (%2F, %61ssess) slip past, because the service decodes them.
    const claimAiLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'rate_limited' } });
    app.use('/api/claims/drafts', (req, res, next) => (req.method === 'POST' ? claimAiLimit(req, res, next) : next()));
    // KYC document checks and appeals also call the AI.
    const kycAiLimit = rateLimit({ windowMs: 60_000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'rate_limited' } });
    app.use('/api/users/me/kyc', (req, res, next) => (req.method === 'POST' ? kycAiLimit(req, res, next) : next()));
    app.use('/api/claims', (req, res, next) => {
      if (req.method !== 'POST') return next();
      let p;
      try { p = decodeURIComponent(req.path); } catch { p = 'appeal'; } // malformed encoding: rate-limit it, never crash
      return /appeal|supplementary/i.test(p) ? claimAiLimit(req, res, next) : next();
    });
  }

  app.get('/health', (_req, res) => res.json({ status: 'ok', service: NAME }));
  app.get('/health/all', async (_req, res) => {
    const checks = await Promise.all(routes.map(async (r) => {
      try {
        const h = await fetch(`${r.target}/health`, { signal: AbortSignal.timeout(2000) });
        return { route: r.prefix, target: r.target, status: h.ok ? 'up' : 'down' };
      } catch {
        return { route: r.prefix, target: r.target, status: 'down' };
      }
    }));
    res.status(checks.every((c) => c.status === 'up') ? 200 : 503).json({ gateway: 'up', services: checks });
  });

  // Cookie-authenticated endpoints get an Origin check on top of SameSite=Strict (defence in depth against CSRF).
  app.use(['/api/auth/refresh', '/api/auth/logout'], (req, res, next) => {
    const origin = req.get('origin');
    if (origin && !allowedOrigins.includes(origin)) return res.status(403).json({ error: 'bad_origin' });
    next();
  });

  const authenticate = (mode) => async (req, res, next) => {
    for (const h of TRUSTED_HEADERS) delete req.headers[h];
    const header = req.get('authorization');
    if (header?.startsWith('Bearer ')) {
      try {
        const { payload } = await jwtVerify(header.slice(7), keySet, { issuer, audience, algorithms: ['RS256'] });
        if (!USER_ROLES.has(payload.role)) throw new Error('bad role claim');
        req.headers['x-user-id'] = String(payload.sub);
        req.headers['x-user-email'] = String(payload.email || '');
        req.headers['x-user-role'] = payload.role;
      } catch {
        return res.status(401).json({ error: 'invalid_token' });
      }
    } else if (mode === 'required') {
      return res.status(401).json({ error: 'login_required' });
    }
    delete req.headers.authorization; // services trust the internal headers, not the raw token
    req.headers['x-internal-token'] = internalToken;
    next();
  };

  for (const route of routes) {
    app.use(
      route.prefix,
      authenticate(route.auth),
      createProxyMiddleware({
        target: route.target,
        changeOrigin: true,
        xfwd: true,
        proxyTimeout: route.timeoutMs || 10_000,
        // Express strips the mount prefix; some services keep their resource name as path root.
        pathRewrite: route.rewrite ? (p) => rewritePath(route.rewrite, p) : undefined,
        on: {
          error: (err, req, res) => {
            log(NAME, 'error', 'upstream error', { target: route.target, err: err.code || err.message, requestId: req.id });
            if (!res.headersSent) res.status(502).json({ error: 'upstream_unavailable' });
          },
        },
      }),
    );
  }

  app.use((_req, res) => res.status(404).json({ error: 'not_found' }));
  // Last resort: never leak a stack trace (Express's default handler would in development).
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    log(NAME, 'error', 'gateway error', { err: err?.message, requestId: req.id });
    if (!res.headersSent) res.status(err?.status === 400 ? 400 : 500).json({ error: err?.status === 400 ? 'bad_request' : 'internal_error' });
  });
  return app;
}
