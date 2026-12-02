// Access token lives in memory only (not localStorage -> not stealable by XSS from storage).
// Session survives reloads via the httpOnly, SameSite=Strict refresh cookie scoped to /api/auth.
let accessToken = null;
let listener = () => {};

export const onSessionChange = (fn) => { listener = fn; };

export function setSession(session) {
  accessToken = session?.access_token || null;
  listener(session?.user || null);
}

let refreshing = null;
export function refresh() {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    .then(async (r) => {
      if (!r.ok) { setSession(null); return false; }
      setSession(await r.json());
      return true;
    })
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function api(path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && retry && accessToken && (await refresh())) {
    return api(path, { method, body, headers, retry: false });
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.details = data?.details;
    throw err;
  }
  return data;
}

export const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

export function errorText(e) {
  if (!e) return '';
  const base = String(e.message || e).replaceAll('_', ' ');
  const details = Array.isArray(e.details) ? `: ${e.details.map((d) => `${d.path} ${d.message}`).join('; ')}` : '';
  return base + details;
}
