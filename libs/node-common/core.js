// Core primitives shared by the other @insure/common modules (kept separate to avoid import cycles).

export class HttpError extends Error {
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.details = details;
  }
}

const REDACT = /(password|token|authorization|cvv|card|pan|secret)/i;
function redact(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, REDACT.test(k) ? '[redacted]' : v]));
}

export function log(service, level, msg, extra = {}) {
  if (process.env.LOG_SILENT === '1') return;
  console.log(JSON.stringify({ ts: new Date().toISOString(), service, level, msg, ...redact(extra) }));
}
