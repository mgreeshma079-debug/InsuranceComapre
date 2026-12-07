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

/** Fetches a binary response (e.g. a claim PDF) with the session token and opens it in a new tab. */
export async function openFile(path, retry = true) {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {} });
  if (res.status === 401 && retry && accessToken && (await refresh())) return openFile(path, false);
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** File -> base64 (without the data: prefix), for JSON uploads. */
export const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',', 2)[1] || '');
  reader.onerror = () => reject(new Error('file_read_failed'));
  reader.readAsDataURL(file);
});

export const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

// Server error codes the customer can act on, in plain words (used everywhere via errorText).
const FRIENDLY = {
  kyc_required: () => 'Please complete your KYC first: My account → Profile → KYC verification.',
  claim_exceeds_remaining_cover: (d) => `This is more than the cover left on your policy${d?.remaining_cover !== undefined ? ` (${inr(d.remaining_cover)} remaining)` : ''}.`,
  claim_rejected_use_appeal: () => 'This claim was rejected. You can appeal the decision instead.',
  supplementary_limit_reached: (d) => `You can add more bills to a claim at most ${d?.max ?? 3} times.`,
  appeal_exists: () => 'You have already appealed this claim.',
  appeal_window_closed: (d) => `Appeals must be made within ${d?.days ?? 30} days of the decision.`,
  not_appealable: () => 'Only rejected or partly approved claims can be appealed.',
  original_reviewer_cannot_decide_appeal: () => 'The person who made the original decision cannot decide the appeal.',
  kyc_attempt_limit: () => 'Too many KYC attempts. Please contact support.',
  pan_in_use: () => 'This PAN is already linked to another account. Please contact support.',
  kyc_changed_during_check: () => 'Your details changed while we were checking the document. Please upload it again.',
  document_changed: () => 'The customer uploaded a new document while you were reviewing. The list has been refreshed; please review again.',
  duplicate_document: (d) => `One of these bills was already used in ${d?.already_used_in || 'another claim'}. The same bill cannot be claimed twice.`,
  appeal_while_supplementary_exists: () => 'This claim has additional bills in progress, so it cannot be appealed at the same time.',
  supplementary_while_appeal_open: () => 'This claim is being appealed. You can add more bills once the appeal is decided.',
  original_claim_has_no_documents: () => 'Bills can only be added to claims filed with documents through the assistant.',
  parent_claim_rejected: () => 'The original claim was rejected, so these additional bills cannot be approved.',
  claim_changed_during_appeal: () => 'The claim changed while your appeal was being prepared. Please check it and try again.',
  appeal_pending: () => 'Decide the open appeal before settling this claim.',
};

export function errorText(e) {
  if (!e) return '';
  if (FRIENDLY[e.message]) return FRIENDLY[e.message](e.details);
  const base = String(e.message || e).replaceAll('_', ' ');
  const details = Array.isArray(e.details) ? `: ${e.details.map((d) => `${d.path} ${d.message}`).join('; ')}` : '';
  return base + details;
}
