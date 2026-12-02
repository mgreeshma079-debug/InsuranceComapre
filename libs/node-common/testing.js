// Test helpers for node:test - spin an app on an ephemeral port and call it like the gateway would.
export const TEST_TOKEN = 'test-internal-token';

export function setupTestEnv() {
  process.env.INTERNAL_SERVICE_TOKEN = TEST_TOKEN;
  process.env.DB_PATH = ':memory:';
  process.env.LOG_SILENT = '1';
}

export async function startTestApp(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, { body, user, internal = true, headers = {} } = {}) {
    const h = { 'content-type': 'application/json', ...headers };
    if (internal) h['x-internal-token'] = TEST_TOKEN;
    if (user) Object.assign(h, { 'x-user-id': user.id, 'x-user-email': user.email || '', 'x-user-role': user.role });
    const res = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  return { base, call, close: () => new Promise((r) => server.close(r)) };
}

export const CUSTOMER = { id: 'u-customer-1', email: 'c1@example.com', role: 'customer' };
export const CUSTOMER2 = { id: 'u-customer-2', email: 'c2@example.com', role: 'customer' };
export const ADMIN = { id: 'u-admin', email: 'admin@example.com', role: 'admin' };
export const SERVICE = { id: 'svc-test', email: '', role: 'service' };
