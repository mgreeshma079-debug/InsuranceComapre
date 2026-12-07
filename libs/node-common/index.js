// Shared bootstrap for every Node microservice.
// Security-relevant: internal-token auth, role checks, input validation, safe error handling.
import express from 'express';
import helmet from 'helmet';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

import { HttpError, log } from './core.js';

export { z };
export { HttpError, log };
export { maskPii, looksLikeInjection } from './pii.js';
export { azureChat, aiConfigured, azureChatConfig, azureChatUrl } from './ai.js';
export { GUARDRAIL_SCHEMA, recordGuardrail, guardrailSummary } from './guardrails.js';

/**
 * largeJsonPaths: { '/exact/path': '8mb' } raises the JSON body limit for POST requests to that exact path only.
 * Every other request keeps the 100kb default.
 */
export function createServiceApp(name, { largeJsonPaths = {} } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(helmet());
  const defaultJson = express.json({ limit: '100kb' });
  const largeJson = new Map(Object.entries(largeJsonPaths).map(([p, limit]) => [p, express.json({ limit })]));
  app.use((req, res, next) => {
    const parser = req.method === 'POST' ? largeJson.get(req.path) : undefined;
    return (parser || defaultJson)(req, res, next);
  });
  app.use((req, res, next) => {
    req.id = req.get('x-request-id') || crypto.randomUUID();
    res.set('x-request-id', req.id);
    const start = Date.now();
    res.on('finish', () =>
      log(name, 'info', 'request', { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start, requestId: req.id }),
    );
    next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: name }));
  return app;
}

/** Must be called after all routes are registered. */
export function finalizeApp(app, name) {
  app.use((_req, res) => res.status(404).json({ error: 'not_found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'payload_too_large' });
    log(name, 'error', err?.message || 'unknown', { stack: err?.stack, requestId: req.id });
    res.status(500).json({ error: 'internal_error' });
  });
  return app;
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  return ab.length === bb.length && ab.length > 0 && crypto.timingSafeEqual(ab, bb);
}

/**
 * Every non-health route sits behind this. Only the gateway / sibling services know the token,
 * so x-user-* headers can only be trusted after this check passes.
 */
export function requireInternal(req, _res, next) {
  const expected = process.env.INTERNAL_SERVICE_TOKEN;
  if (!expected) return next(new HttpError(500, 'service_misconfigured'));
  if (!safeEqual(req.get('x-internal-token'), expected)) return next(new HttpError(401, 'unauthenticated'));
  const id = req.get('x-user-id');
  req.user = id ? { id, email: req.get('x-user-email') || '', role: req.get('x-user-role') || 'customer' } : null;
  next();
}

export function requireUser(req, _res, next) {
  return req.user ? next() : next(new HttpError(401, 'login_required'));
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'login_required'));
    if (!roles.includes(req.user.role)) return next(new HttpError(403, 'forbidden'));
    next();
  };
}

export const isStaff = (user) => ['admin', 'agent', 'service'].includes(user?.role);

export function validate(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(422, 'validation_failed', result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return result.data;
}

export function openDb(serviceDir, schemaSql) {
  let file = process.env.DB_PATH;
  if (!file) {
    const dir = path.join(serviceDir, 'data');
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'db.sqlite');
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(schemaSql);
  return db;
}

export const SERVICE_IDENTITY = (name) => ({ id: `svc-${name}`, email: '', role: 'service' });

/** Service-to-service HTTP call with internal token + propagated identity. */
export async function callService(baseUrl, urlPath, { method = 'GET', body, user, requestId } = {}) {
  const headers = { 'content-type': 'application/json', 'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '' };
  if (requestId) headers['x-request-id'] = requestId;
  if (user) Object.assign(headers, { 'x-user-id': user.id, 'x-user-email': user.email || '', 'x-user-role': user.role });
  let res;
  try {
    res = await fetch(baseUrl + urlPath, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
  } catch {
    throw new HttpError(503, 'upstream_unavailable', { upstream: baseUrl });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status >= 500 ? 502 : res.status, data.error || 'upstream_error', data.details);
  return data;
}

// Loopback by default (native dev). Containers set HOST=0.0.0.0 so other containers on the private network can reach it.
export function startServer(app, name, port, host = process.env.HOST || '127.0.0.1') {
  return app.listen(port, host, () => log(name, 'info', `listening on http://${host}:${port}`));
}
