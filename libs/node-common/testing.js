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
export const AGENT = { id: 'u-agent', email: 'agent@example.com', role: 'agent' };

/**
 * Minimal valid PDF with real Helvetica text (one page per entry), with correct xref offsets so pdf.js can
 * extract it. `pages` is a string (one page, '\n' separates lines) or an array of strings (one per page).
 * Pass '' for a page without any text.
 */
export function makePdf(pages) {
  const list = Array.isArray(pages) ? pages : [pages];
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const n = list.length;
  const fontId = 3 + n * 2;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = list.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
  list.forEach((text, i) => {
    const content = text
      ? `BT /F1 11 Tf 50 780 Td 14 TL ${text.split('\n').map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`
      : '0 0 m 100 100 l S';
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  });
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
