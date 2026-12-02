import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorText, inr } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon from '../components/Icon.jsx';
import { Badge, Empty, Skeleton } from '../components/ui.jsx';
import AskPanel from '../components/AskPanel.jsx';
import KnowledgeBase from '../components/KnowledgeBase.jsx';

const STATUSES = [['FLAGGED', 'alert', 'var(--bad)', 'var(--bad-soft)'], ['SUBMITTED', 'clock', 'var(--warn)', 'var(--warn-soft)'], ['APPROVED', 'check', 'var(--brand)', 'var(--brand-soft)'], ['REJECTED', 'close', 'var(--muted)', 'var(--bg)'], ['SETTLED', 'rupee', 'var(--ok)', 'var(--ok-soft)']];
const pretty = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());

export default function Staff() {
  const { user } = useAuth();
  const [status, setStatus] = useState('FLAGGED');
  const [all, setAll] = useState(null);
  const [notes, setNotes] = useState({});
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(() => api('/claims').then((d) => setAll(d.items)).catch(setError), []);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => Object.fromEntries(STATUSES.map(([s]) => [s, (all || []).filter((c) => c.status === s).length])), [all]);
  const totals = useMemo(() => ({
    pending: (all || []).filter((c) => ['SUBMITTED', 'FLAGGED'].includes(c.status)).reduce((a, c) => a + c.claim_amount, 0),
    settled: (all || []).filter((c) => c.status === 'SETTLED').reduce((a, c) => a + (c.approved_amount || 0), 0),
  }), [all]);
  const claims = (all || []).filter((c) => c.status === status).sort((a, b) => b.fraud_score - a.fraud_score);

  const act = async (id, fn) => {
    setBusyId(id);
    try { setError(null); await fn(); await load(); } catch (err) { setError(err); } finally { setBusyId(null); }
  };
  const decide = (c, decision) => act(c.id, () => api(`/claims/${c.id}/decision`, {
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
            <div><b>{all ? counts[s] : '–'}</b><span>{s === 'FLAGGED' ? 'Flagged' : pretty(s.toLowerCase())}</span></div>
          </button>
        ))}
      </div>

      {error && <div className="alert" style={{ marginTop: '1rem' }}><Icon name="alert" size={18} />{errorText(error)}</div>}
      <div style={{ marginTop: '1.4rem' }}>
        {!all && <Skeleton h={150} count={2} />}
        {all && claims.length === 0 && <div className="card"><Empty icon={<Icon name="check" size={44} />} title={`No ${status === 'FLAGGED' ? 'flagged' : status.toLowerCase()} claims`}>Nothing needs your attention here.</Empty></div>}
        <div className="grid">
          {claims.map((c) => (
            <div key={c.id} className="card" style={{ opacity: busyId === c.id ? 0.6 : 1, transition: 'opacity .2s' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '.8rem', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ display: 'flex', gap: '.6rem', alignItems: 'center', flexWrap: 'wrap' }}><h3 style={{ margin: 0 }}>{c.claim_number}</h3><Badge status={c.status} staff /></div>
                  <span className="small muted">Policy {c.policy_number} · {pretty(c.claim_type)} · incident {c.incident_date}</span>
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
              {c.reviewer_note && <p className="small muted" style={{ margin: '.7rem 0 0' }}>Note: {c.reviewer_note}</p>}
              {['SUBMITTED', 'FLAGGED'].includes(c.status) && (
                <div style={{ display: 'flex', gap: '.6rem', flexWrap: 'wrap', marginTop: '1rem' }}>
                  <input style={{ flex: '1 1 220px' }} placeholder="Reviewer note (optional)" value={notes[c.id] || ''} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} aria-label="Reviewer note" />
                  <button className="btn blue" disabled={busyId === c.id} onClick={() => decide(c, 'APPROVED')}><Icon name="check" size={17} />Approve {inr(c.claim_amount)}</button>
                  <button className="btn danger" disabled={busyId === c.id} onClick={() => decide(c, 'REJECTED')}><Icon name="close" size={17} />Reject</button>
                </div>
              )}
              {c.status === 'APPROVED' && (user.role === 'admin'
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
      <KnowledgeBase isAdmin={user.role === 'admin'} />
    </div>
  );
}
