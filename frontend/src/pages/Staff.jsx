import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorText, inr, openFile } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon from '../components/Icon.jsx';
import { Badge, Empty, Skeleton } from '../components/ui.jsx';
import AskPanel from '../components/AskPanel.jsx';
import GuardrailDashboard from '../components/GuardrailDashboard.jsx';
import KnowledgeBase from '../components/KnowledgeBase.jsx';
import KycReviews from '../components/KycReviews.jsx';

const STATUSES = [['FLAGGED', 'alert', 'var(--bad)', 'var(--bad-soft)'], ['SUBMITTED', 'clock', 'var(--warn)', 'var(--warn-soft)'], ['APPEALS', 'scale', '#7c3aed', '#f3e8ff'], ['APPROVED', 'check', 'var(--brand)', 'var(--brand-soft)'], ['REJECTED', 'close', 'var(--muted)', 'var(--bg)'], ['SETTLED', 'rupee', 'var(--ok)', 'var(--ok-soft)']];
const APPEAL_AI = { UPHOLD: ['Uphold', 'ok'], PARTIAL: ['Partly uphold', 'warn'], DISMISS: ['Dismiss', 'bad'], UNCLEAR: ['Unclear', 'warn'] };

/** A customer's appeal: reason, new documents, the AI's review, and (for an admin who did not decide the claim) the decision. */
function AppealReview({ claim, user, busy, onDecide, onError }) {
  const a = claim.appeal;
  const [amount, setAmount] = useState(claim.claim_amount);
  const [note, setNote] = useState('');
  const r = a.ai_review;
  const [label, cls] = APPEAL_AI[r?.recommendation] || ['Not reviewed', 'warn'];
  const canDecide = a.status === 'OPEN' && user.role === 'admin' && claim.reviewer_id !== user.id;
  return (
    <div className="ai-review" style={{ borderColor: '#7c3aed' }}>
      <div className="ai-review-head">
        <b>Appeal ({a.status.toLowerCase()})</b>
        <span className="small muted">against {a.prior_status.toLowerCase()}{a.prior_amount ? ` at ${inr(a.prior_amount)}` : ''}</span>
        {r && <span className={`ai-pill ${cls}`}><Icon name="sparkle" size={13} />AI: {label}</span>}
      </div>
      <p className="small" style={{ margin: '.5rem 0' }}><b>Customer:</b> {a.reason}</p>
      {r && <>
        {r.reasons?.length > 0 && <ul className="ai-list">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
        <p className="small" style={{ margin: '.3rem 0' }}><b>New evidence:</b> {r.new_evidence}</p>
        {r.agent_notes && <p className="small" style={{ margin: '.3rem 0' }}><b>AI notes (unverified):</b> {r.agent_notes}</p>}
      </>}
      {a.documents?.length > 0 && (
        <ul className="ai-docs">{a.documents.map((d) => {
          const [dcls, icon] = DOC_VERDICT[d.verdict];
          return (
            <li key={d.id} className={dcls}><Icon name={icon} size={15} />
              <div><b>{d.filename}</b>{d.summary && <div className="small">{d.summary}</div>}{d.issues?.length > 0 && <div className="small" style={{ color: 'var(--bad)' }}>{d.issues.join('; ')}</div>}</div>
              <button type="button" className="btn ghost small" onClick={() => openFile(`/claims/${claim.id}/appeal/documents/${d.id}`).catch(onError)}>View PDF</button>
            </li>
          );
        })}</ul>
      )}
      {a.status !== 'OPEN' && <p className="small" style={{ margin: '.5rem 0 0' }}><b>Decision:</b> {a.reviewer_note}{a.decided_amount ? ` · approved ${inr(a.decided_amount)}` : ''}</p>}
      {a.status === 'OPEN' && !canDecide && (
        <p className="small muted" style={{ margin: '.5rem 0 0' }}>{user.role !== 'admin' ? 'An admin decides appeals.' : 'You made the original decision, so another admin must decide this appeal.'}</p>
      )}
      {canDecide && (
        <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginTop: '.7rem' }}>
          <input style={{ flex: '1 1 200px' }} placeholder="Decision note (required)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Appeal decision note" />
          <input type="number" style={{ width: 130 }} min="1" max={claim.claim_amount} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Approved amount" />
          <button type="button" className="btn blue small" disabled={busy || note.trim().length < 3} onClick={() => onDecide({ decision: 'UPHELD', approved_amount: Number(amount), note })}><Icon name="check" size={15} />Uphold at {inr(amount || 0)}</button>
          <button type="button" className="btn danger small" disabled={busy || note.trim().length < 3} onClick={() => onDecide({ decision: 'DISMISSED', note })}><Icon name="close" size={15} />Dismiss</button>
        </div>
      )}
    </div>
  );
}
const pretty = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const AI_VERDICT = { LIKELY_ELIGIBLE: ['Likely eligible', 'ok'], NEEDS_MORE_INFO: ['Needs more info', 'warn'], NOT_ELIGIBLE: ['Not eligible', 'bad'] };
const DOC_VERDICT = { ACCEPTED: ['ok', 'check'], NEEDS_REVIEW: ['warn', 'eye'], REJECTED: ['bad', 'close'] };

/** True when the agent's decision goes against the AI recommendation (then a note is required for the audit trail). */
const overridesAi = (c, decision) => {
  const v = c.ai_assessment?.verdict;
  return (v === 'LIKELY_ELIGIBLE' && decision === 'REJECTED') || (v === 'NOT_ELIGIBLE' && decision === 'APPROVED');
};

/** AI recommendation + document checks. Input for the agent; the agent's decision is final. */
function AiReview({ claim, onError }) {
  const a = claim.ai_assessment;
  if (!a && !claim.documents?.length) return <p className="small muted" style={{ margin: '.7rem 0 0' }}>Filed without the AI assistant: no documents attached.</p>;
  const [label, cls] = AI_VERDICT[a?.verdict] || ['Not assessed', 'warn'];
  return (
    <div className="ai-review">
      <div className="ai-review-head">
        <span className={`ai-pill ${cls}`}><Icon name="sparkle" size={13} />AI recommendation: {label}</span>
        {a && <span className="small muted">confidence {a.confidence}</span>}
      </div>
      {a?.reasons?.length > 0 && <ul className="ai-list">{a.reasons.map((r) => <li key={r.text}>{r.text} <span className="muted small">{r.source}</span></li>)}</ul>}
      {a?.agent_notes && <p className="small" style={{ margin: '.4rem 0' }}><b>AI notes (unverified, generated from customer documents):</b> {a.agent_notes}</p>}
      {a?.server_findings?.length > 0 && <p className="small" style={{ margin: '.4rem 0', color: 'var(--bad)' }}><b>Server checks:</b> {a.server_findings.join('; ')}</p>}
      {a?.missing?.length > 0 && <p className="small" style={{ margin: '.4rem 0' }}><b>Missing:</b> {a.missing.join(', ')}</p>}
      {a?.clauses?.length > 0 && <p className="small muted" style={{ margin: '.4rem 0' }}>Clauses: {a.clauses.map((c) => `[${c.ref}] ${c.title} · ${c.section}`).join(' | ')}</p>}
      {claim.documents?.length > 0 && (
        <ul className="ai-docs">
          {claim.documents.map((d) => {
            const [dcls, icon] = DOC_VERDICT[d.verdict];
            return (
              <li key={d.id} className={dcls}>
                <Icon name={icon} size={15} />
                <div>
                  <b>{d.label}</b> <span className="small muted">{d.filename} · {d.pages} p · AI saw: {d.detected_type}</span>
                  {d.summary && <div className="small">{d.summary}</div>}
                  {d.issues?.length > 0 && <div className="small" style={{ color: 'var(--bad)' }}>{d.issues.join('; ')}</div>}
                </div>
                <button type="button" className="btn ghost small" onClick={() => openFile(`/claims/${claim.id}/documents/${d.id}`).catch(onError)}>View PDF</button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="small muted" style={{ margin: '.5rem 0 0' }}>The AI only recommends. Check the documents yourself; your decision is final.</p>
    </div>
  );
}

export default function Staff() {
  const { user } = useAuth();
  const [status, setStatus] = useState('FLAGGED');
  const [all, setAll] = useState(null);
  const [notes, setNotes] = useState({});
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(() => api('/claims').then((d) => setAll(d.items)).catch(setError), []);
  useEffect(() => { load(); }, [load]);

  const inFilter = (c, s) => (s === 'APPEALS' ? c.appeal?.status === 'OPEN' : c.status === s);
  const counts = useMemo(() => Object.fromEntries(STATUSES.map(([s]) => [s, (all || []).filter((c) => inFilter(c, s)).length])), [all]);
  const totals = useMemo(() => ({
    pending: (all || []).filter((c) => ['SUBMITTED', 'FLAGGED'].includes(c.status)).reduce((a, c) => a + c.claim_amount, 0),
    settled: (all || []).filter((c) => c.status === 'SETTLED').reduce((a, c) => a + (c.approved_amount || 0), 0),
  }), [all]);
  const claims = (all || []).filter((c) => inFilter(c, status)).sort((a, b) => b.fraud_score - a.fraud_score);

  const act = async (id, fn) => {
    setBusyId(id);
    try { setError(null); await fn(); await load(); } catch (err) { setError(err); } finally { setBusyId(null); }
  };
  const decide = (c, decision) => {
    if (overridesAi(c, decision) && !(notes[c.id] || '').trim()) {
      setError(new Error('Add a reviewer note explaining why you disagree with the AI recommendation'));
      return undefined;
    }
    return decideNow(c, decision);
  };
  const decideNow = (c, decision) => act(c.id, () => api(`/claims/${c.id}/decision`, {
    method: 'POST',
    body: { decision, note: notes[c.id] || (decision === 'APPROVED' ? 'Documents verified' : 'Not covered under policy terms'), ...(decision === 'APPROVED' ? { approved_amount: c.claim_amount } : {}) },
  }));
  const settle = (c) => act(c.id, () => api(`/claims/${c.id}/settle`, { method: 'POST' }));

  return (
    <div className="container page">
      <div className="dash-head">
        <div>
          <div className="kicker">Claims desk · {user.role}</div>
          <h1 style={{ fontSize: 'clamp(1.7rem,3vw,2.3rem)', margin: 0 }}>Review & settle claims</h1>
          <p className="muted" style={{ margin: '.3rem 0 0' }}>Flagged claims are sorted by fraud score, highest risk first.</p>
        </div>
        <div style={{ display: 'flex', gap: '1.6rem', flexWrap: 'wrap' }}>
          <div className="kpi"><div><b>{inr(totals.pending)}</b><span>Awaiting review</span></div></div>
          <div className="kpi"><div><b style={{ color: 'var(--ok)' }}>{inr(totals.settled)}</b><span>Paid out</span></div></div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))' }}>
        {STATUSES.map(([s, icon, color, tint]) => (
          <button key={s} className="card hover kpi" onClick={() => setStatus(s)} style={{ textAlign: 'left', cursor: 'pointer', outline: s === status ? `2px solid ${color}` : 'none' }}>
            <span className="kicon" style={{ background: tint, color }}><Icon name={icon} /></span>
            <div><b>{all ? counts[s] : '–'}</b><span>{{ FLAGGED: 'Flagged', APPEALS: 'Open appeals' }[s] || pretty(s.toLowerCase())}</span></div>
          </button>
        ))}
      </div>

      {error && <div className="alert" style={{ marginTop: '1rem' }}><Icon name="alert" size={18} />{errorText(error)}</div>}
      <div style={{ marginTop: '1.4rem' }}>
        {!all && <Skeleton h={150} count={2} />}
        {all && claims.length === 0 && <div className="card"><Empty icon={<Icon name="check" size={44} />} title={status === 'APPEALS' ? 'No open appeals' : `No ${status === 'FLAGGED' ? 'flagged' : status.toLowerCase()} claims`}>Nothing needs your attention here.</Empty></div>}
        <div className="grid">
          {claims.map((c) => (
            <div key={c.id} className="card" style={{ opacity: busyId === c.id ? 0.6 : 1, transition: 'opacity .2s' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '.8rem', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ display: 'flex', gap: '.6rem', alignItems: 'center', flexWrap: 'wrap' }}><h3 style={{ margin: 0 }}>{c.claim_number}</h3><Badge status={c.status} staff /></div>
                  <span className="small muted">Policy {c.policy_number} · {pretty(c.claim_type)} · incident {c.incident_date}
                    {c.parent_claim_number && <b style={{ color: 'var(--warn)' }}> · additional bills for {c.parent_claim_number}</b>}</span>
                  {c.supplementary_claims?.length > 0 && <div className="small muted">Additional bills: {c.supplementary_claims.map((s) => `${s.claim_number} ${inr(s.claim_amount)} (${s.status.toLowerCase()})`).join(' · ')}</div>}
                </div>
                <div style={{ textAlign: 'right' }}><div className="small muted">Claimed</div><b style={{ font: "800 1.4rem 'Plus Jakarta Sans'", color: 'var(--ink)' }}>{inr(c.claim_amount)}</b></div>
              </div>
              <p style={{ margin: '.9rem 0' }}>{c.description}</p>
              <div className="fraud">
                <span className="muted">Fraud risk</span>
                <div className="meter"><i style={{ width: `${Math.max(4, c.fraud_score * 100)}%` }} /></div>
                <b style={{ color: c.fraud_score >= 0.6 ? 'var(--bad)' : 'var(--ink)' }}>{c.fraud_score}</b>
              </div>
              {c.fraud_reasons.length > 0 && <div className="chips" style={{ marginTop: '.6rem' }}>{c.fraud_reasons.map((r) => <span key={r} className="chip" style={{ color: 'var(--bad)' }}>{pretty(r)}</span>)}</div>}
              <AiReview claim={c} onError={setError} />
              {c.appeal && <AppealReview claim={c} user={user} busy={busyId === c.id} onError={setError}
                onDecide={(body) => act(c.id, () => api(`/claims/${c.id}/appeal/decision`, { method: 'POST', body }))} />}
              {c.reviewer_note && <p className="small muted" style={{ margin: '.7rem 0 0' }}>Note: {c.reviewer_note}</p>}
              {['SUBMITTED', 'FLAGGED'].includes(c.status) && (
                <div style={{ display: 'flex', gap: '.6rem', flexWrap: 'wrap', marginTop: '1rem' }}>
                  <input style={{ flex: '1 1 220px' }} placeholder="Reviewer note (optional)" value={notes[c.id] || ''} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} aria-label="Reviewer note" />
                  <button className="btn blue" disabled={busyId === c.id} onClick={() => decide(c, 'APPROVED')}><Icon name="check" size={17} />Approve {inr(c.claim_amount)}</button>
                  <button className="btn danger" disabled={busyId === c.id} onClick={() => decide(c, 'REJECTED')}><Icon name="close" size={17} />Reject</button>
                </div>
              )}
              {c.status === 'APPROVED' && c.appeal?.status !== 'OPEN' && (user.role === 'admin'
                ? <button className="btn primary" style={{ marginTop: '1rem' }} disabled={busyId === c.id} onClick={() => settle(c)}><Icon name="rupee" size={17} />Settle {inr(c.approved_amount)}</button>
                : <p className="small muted" style={{ marginTop: '.8rem' }}>Approved for {inr(c.approved_amount)}, awaiting admin settlement.</p>)}
            </div>
          ))}
        </div>
      </div>

      <AskPanel
        title="Claims copilot"
        subtitle="Searches policy wordings and the internal claims SOP. Use it to check clauses before deciding."
        suggestions={['What are common fraud signals?', 'When must a claim be escalated to an admin?', 'Is cataract covered in the first year under Arogya Basic?']}
      />
      <KycReviews />
      {user.role === 'admin' && <GuardrailDashboard />}
      <KnowledgeBase isAdmin={user.role === 'admin'} />
    </div>
  );
}
