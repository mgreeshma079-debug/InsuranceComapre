import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText, fileToBase64, inr } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon from './Icon.jsx';

// Claim types the server accepts per policy category (mirrors services/claims-service/app/checklist.py).
const TYPES = {
  health: ['hospitalisation', 'medical_emergency', 'accident', 'other'],
  motor: ['accident', 'theft', 'other'],
  life: ['death'],
  travel: ['trip_cancellation', 'medical_emergency', 'accident', 'theft', 'other'],
};
const MAX_MB = 5;
const pretty = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const today = () => new Date().toISOString().slice(0, 10);

const FRIENDLY = {
  pdf_has_no_text: 'This PDF looks like a scanned image, so its text cannot be read. Please upload the digital PDF (with selectable text) you received from the hospital, garage or provider.',
  pdf_required: 'Please upload a PDF file.',
  file_too_large: `The file is larger than ${MAX_MB} MB. Please upload a smaller PDF.`,
  pdf_encrypted: 'This PDF is password-protected. Please upload an unlocked copy.',
  pdf_unreadable: 'We could not open this PDF. Please try another copy.',
  pdf_too_many_pages: 'This PDF has too many pages. Please upload only the relevant pages.',
  incident_outside_coverage: 'The incident date must be within your policy period and not in the future.',
  claim_exceeds_sum_insured: 'The amount is higher than your sum insured.',
  claim_type_not_applicable: 'That claim type is not available for this policy.',
  ai_not_configured: 'The AI assistant is not configured yet. Please use "File claim" later or contact support.',
  ai_unavailable: 'The AI assistant is temporarily unavailable. Please try again in a minute.',
  rate_limited: 'Too many uploads in a short time. Please wait a minute and try again.',
  upload_limit_reached: 'You have reached the upload limit for this claim. Please contact support.',
  too_many_open_drafts: 'You have too many unfinished claims. Please finish one first.',
  assessment_limit_reached: 'This claim has been checked too many times. Please submit it or contact support.',
  draft_expired: 'This unfinished claim expired after 7 days without activity. Please start a new claim.',
  documents_changed: 'A document changed while I was checking. Please run the check again.',
  draft_changed_or_submitted: 'Your documents changed after the last check, or the claim was already sent. Please check again.',
};
const msg = (e) => FRIENDLY[e?.message] || errorText(e);

const DOC_STATE = {
  ACCEPTED: { label: 'Looks right', cls: 'ok', icon: 'check' },
  NEEDS_REVIEW: { label: 'Needs a closer look', cls: 'warn', icon: 'eye' },
  REJECTED: { label: 'Not the right document', cls: 'bad', icon: 'close' },
};
const VERDICT = {
  LIKELY_ELIGIBLE: { label: 'Looks eligible', cls: 'ok', icon: 'check' },
  NEEDS_MORE_INFO: { label: 'More information needed', cls: 'warn', icon: 'alert' },
  NOT_ELIGIBLE: { label: 'May not be covered', cls: 'bad', icon: 'close' },
};

function Bot({ children }) {
  return <div className="ca-msg bot"><span className="ca-avatar"><Icon name="sparkle" size={15} /></span><div className="ca-bubble">{children}</div></div>;
}
function Me({ children }) {
  return <div className="ca-msg me"><div className="ca-bubble">{children}</div></div>;
}

function DocResult({ doc }) {
  const s = DOC_STATE[doc.verdict];
  return (
    <div className={`ca-result ${s.cls}`}>
      <b><Icon name={s.icon} size={15} />{s.label}</b>
      {doc.summary && <p>{doc.summary}</p>}
      {doc.issues?.length > 0 && <ul>{doc.issues.map((i) => <li key={i}>{i}</li>)}</ul>}
    </div>
  );
}

/** Uploads one document of the checklist. */
function UploadStep({ item, draftId, onUploaded, onSkip }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);
  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    if (file.type && file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) { setError(new Error('pdf_required')); return; }
    if (file.size > MAX_MB * 1024 * 1024) { setError(new Error('file_too_large')); return; }
    setBusy(true);
    try {
      const content_base64 = await fileToBase64(file);
      const r = await api(`/claims/drafts/${draftId}/documents`, { method: 'POST', body: { doc_key: item.key, filename: file.name, content_base64 } });
      onUploaded(r.draft, file.name);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <Bot>
      <p>Please upload your <b>{item.label}</b>{item.required ? '' : ' (optional)'}.</p>
      <p className="small muted">{item.hint}</p>
      <input ref={inputRef} type="file" accept="application/pdf,.pdf" hidden onChange={pick} aria-label={`Upload ${item.label}`} />
      <div className="ca-actions">
        <button type="button" className="btn primary small" disabled={busy} onClick={() => inputRef.current?.click()}>
          <Icon name="doc" size={16} />{busy ? 'Checking document…' : item.document ? 'Upload a different file' : 'Choose PDF'}
        </button>
        {onSkip && <button type="button" className="btn small" disabled={busy} onClick={onSkip}>{item.document ? 'Keep the current file' : 'Skip'}</button>}
      </div>
      {busy && <p className="small muted">Reading the PDF and checking it against your claim…</p>}
      {error && <div className="alert" style={{ marginTop: '.6rem' }}><Icon name="alert" size={16} />{msg(error)}</div>}
    </Bot>
  );
}

/**
 * Guided, AI-checked claim filing inside the chat assistant.
 * 1. pick policy  2. claim details  3. upload each required document (AI checks each)  4. AI pre-assessment  5. submit to an agent
 */
export default function ClaimAssistant({ policyId, onDone, parentClaim }) {
  const { user } = useAuth();
  const [policies, setPolicies] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [form, setForm] = useState({ claim_type: '', incident_date: today(), claim_amount: '', description: '' });
  const [draft, setDraft] = useState(null);
  const [log, setLog] = useState([]); // [{key, filename}] uploads in this session, in order
  const [skipped, setSkipped] = useState([]);
  const [replacing, setReplacing] = useState(null); // doc key the customer chose to re-upload
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [claim, setClaim] = useState(null);
  const endRef = useRef(null);

  useEffect(() => {
    if (user?.role !== 'customer' || parentClaim) return; // supplementary: the policy comes from the original claim
    api('/policies').then((d) => {
      const active = d.items.filter((p) => p.status === 'ACTIVE');
      setPolicies(active);
      const pre = active.find((p) => p.id === policyId) || (active.length === 1 ? active[0] : null);
      if (pre) choosePolicy(pre);
    }).catch(setError);
  }, [user, policyId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [draft, log, claim, policy]);

  function choosePolicy(p) {
    setPolicy(p);
    setForm((f) => ({ ...f, claim_type: TYPES[p.category]?.[0] || 'other' }));
  }

  if (!user) return <Bot><p>Please <Link to="/login">log in</Link> to file a claim. I'll then guide you through the documents.</p></Bot>;
  if (user.role !== 'customer') return <Bot><p>Claims are filed by customers. Use the claims desk to review them.</p></Bot>;

  async function createDraft(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      setDraft(parentClaim
        ? await api(`/claims/${parentClaim.id}/supplementary`, { method: 'POST', body: { claim_amount: Number(form.claim_amount), description: form.description } })
        : await api('/claims/drafts', { method: 'POST', body: { ...form, policy_id: policy.id, claim_amount: Number(form.claim_amount) } }));
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  async function assess() {
    setBusy(true); setError(null);
    try { setDraft(await api(`/claims/drafts/${draft.id}/assess`, { method: 'POST' })); } catch (err) { setError(err); } finally { setBusy(false); }
  }
  async function submit() {
    setBusy(true); setError(null);
    try {
      const c = await api(`/claims/drafts/${draft.id}/submit`, { method: 'POST' });
      setClaim(c);
      onDone?.(c);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  // Next document to ask for: required ones first, then optional ones the customer has not skipped.
  const items = draft?.checklist || [];
  const next = items.find((i) => i.key === replacing)
    || items.find((i) => i.required && !i.document && !skipped.includes(i.key))
    || items.find((i) => i.required && i.document && i.document.verdict === 'REJECTED' && !skipped.includes(i.key))
    || items.find((i) => !i.required && !i.document && !skipped.includes(i.key));
  // Replacing: "cancel" goes back. Otherwise optional docs (or a required one already uploaded) can be skipped.
  const skipHandler = (item) => {
    if (replacing) return () => setReplacing(null);
    if (!item.required || item.document) return () => setSkipped((s) => [...s, item.key]);
    return null;
  };
  const f = (k) => ({ id: `ca-${k}`, value: form[k], onChange: (e) => setForm({ ...form, [k]: e.target.value }) });

  return (
    <div className="ca">
      {/* supplementary: only the extra amount and what it is for */}
      {parentClaim && !draft && (
        <Bot>
          <p>How much more are you claiming, and for what?</p>
          <form className="form ca-form" onSubmit={createDraft}>
            <label className="field">Additional amount (₹)<input type="number" min="1" {...f('claim_amount')} required /></label>
            <label className="field">What are these expenses for?<textarea minLength={10} maxLength={2000} placeholder="e.g. Follow-up visit on 10 Dec and medicines prescribed at discharge." {...f('description')} required /></label>
            <button type="submit" className="btn primary small" disabled={busy}>{busy ? 'Saving…' : 'Continue'}</button>
          </form>
        </Bot>
      )}

      {/* 1. policy */}
      {!policy && !parentClaim && (
        <Bot>
          {policies === null && !error && <p className="muted">Loading your policies…</p>}
          {policies?.length === 0 && <p>You have no active policy to claim on.</p>}
          {policies?.length > 0 && <>
            <p>Which policy is this claim for?</p>
            <div className="ca-actions">{policies.map((p) => (
              <button type="button" key={p.id} className="btn small" onClick={() => choosePolicy(p)}>{p.plan_name} · {p.policy_number}</button>
            ))}</div>
          </>}
        </Bot>
      )}
      {policy && <Me>{policy.plan_name} · {policy.policy_number}</Me>}

      {/* 2. details */}
      {policy && !draft && (
        <Bot>
          <p>Tell me what happened. Cover: <b>{inr(policy.sum_insured)}</b>, valid {policy.start_date} to {policy.end_date}.</p>
          <form className="form ca-form" onSubmit={createDraft}>
            <div className="row">
              <label className="field">Claim type<select {...f('claim_type')}>{(TYPES[policy.category] || ['other']).map((t) => <option key={t} value={t}>{pretty(t)}</option>)}</select></label>
              <label className="field">Incident date<input type="date" min={policy.start_date} max={today()} {...f('incident_date')} required /></label>
              <label className="field">Amount claimed (₹)<input type="number" min="1" max={policy.sum_insured} {...f('claim_amount')} required /></label>
            </div>
            <label className="field">What happened?<textarea minLength={10} maxLength={2000} placeholder="e.g. Admitted to City Hospital on 2 Dec with dengue, discharged after 3 nights." {...f('description')} required /></label>
            <button type="submit" className="btn primary small" disabled={busy}>{busy ? 'Saving…' : 'Continue'}</button>
          </form>
        </Bot>
      )}

      {/* 3. documents */}
      {draft && <>
        <Me>{draft.parent_claim_id ? `Additional bills for ${draft.parent_claim_number}` : `${pretty(draft.claim_type)} on ${draft.incident_date}`} · {inr(draft.claim_amount)}</Me>
        <Bot>
          <p>{draft.parent_claim_id ? 'For additional expenses' : <>For a <b>{pretty(draft.claim_type).toLowerCase()}</b> claim</>} I need these documents (PDF). I'll check each one as you upload it.</p>
          <ul className="ca-checklist">
            {items.map((i) => {
              const s = i.document && DOC_STATE[i.document.verdict];
              return (
                <li key={i.key} className={s ? s.cls : ''}>
                  <Icon name={s ? s.icon : 'doc'} size={15} />
                  <span>{i.label}{!i.required && <em className="muted"> · optional</em>}</span>
                  {s && <span className="small">{s.label}</span>}
                  {i.document && !claim && replacing !== i.key && (
                    <button type="button" className="ca-link" onClick={() => setReplacing(i.key)}>Replace</button>
                  )}
                </li>
              );
            })}
          </ul>
        </Bot>
        {log.map((u, n) => {
          const item = items.find((i) => i.key === u.key);
          return item?.document && (
            <div key={`${u.key}-${n}`}>
              <Me><Icon name="doc" size={14} /> {u.filename} <span className="muted">· {item.label}</span></Me>
              {n === log.map((x) => x.key).lastIndexOf(u.key) && <Bot><DocResult doc={item.document} /></Bot>}
            </div>
          );
        })}
        {(replacing || !draft.assessment) && next && !claim && (
          <UploadStep key={next.key + (next.document?.id || '')} item={next} draftId={draft.id}
            onUploaded={(d, filename) => { setDraft(d); setReplacing(null); setLog((l) => [...l, { key: next.key, filename }]); }}
            onSkip={skipHandler(next)} />
        )}
        {!draft.assessment && !next && draft.ready_for_assessment && (
          <Bot>
            <p>All the documents are in. Shall I check your claim against your policy wording?</p>
            <button type="button" className="btn primary small" disabled={busy} onClick={assess}><Icon name="sparkle" size={16} />{busy ? 'Checking your claim…' : 'Check my claim'}</button>
          </Bot>
        )}
      </>}

      {/* 4. verdict */}
      {draft?.assessment && !claim && !replacing && (() => {
        const a = draft.assessment;
        const v = VERDICT[a.verdict];
        return (
          <Bot>
            <div className={`ca-result ${v.cls}`}>
              <b><Icon name={v.icon} size={15} />AI pre-check: {v.label}</b>
              <p>{a.customer_message}</p>
              {a.reasons?.length > 0 && <ul>{a.reasons.map((r) => <li key={r.text}>{r.text} {r.source?.startsWith('[') && <sup className="cite">{r.source.slice(1, -1)}</sup>}</li>)}</ul>}
              {a.missing?.length > 0 && <p className="small"><b>Still needed:</b> {a.missing.join(', ')}</p>}
              {a.clauses?.length > 0 && <ol className="ask-sources">{a.clauses.map((c) => <li key={c.ref}><b>{c.ref}</b> {c.title}<span className="muted"> · {c.section}</span></li>)}</ol>}
            </div>
            <p className="small muted">This is an automated recommendation. A claims agent reviews every claim and makes the final decision.</p>
            <div className="ca-actions">
              <button type="button" className="btn primary small" disabled={busy} onClick={submit}><Icon name="arrow" size={16} />{busy ? 'Submitting…' : 'Submit claim for review'}</button>
            </div>
            <p className="small muted">To improve the result, use <b>Replace</b> next to a document above, then check again.</p>
          </Bot>
        );
      })()}

      {/* 5. done */}
      {claim && (
        <Bot>
          <p><b>Claim {claim.claim_number} submitted</b> with {claim.documents.length} documents.</p>
          <p className="small muted">Our claims team will review it and you'll get a notification with the decision. You can track it in My account → Claims.</p>
        </Bot>
      )}

      {error && <div className="alert" style={{ marginTop: '.6rem' }}><Icon name="alert" size={16} />{msg(error)}</div>}
      <div ref={endRef} />
    </div>
  );
}
