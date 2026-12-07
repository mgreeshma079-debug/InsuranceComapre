import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText, fileToBase64, inr, openFile } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon, { CATEGORY_META } from '../components/Icon.jsx';
import { Badge, Empty, Skeleton } from '../components/ui.jsx';
import AskPanel from '../components/AskPanel.jsx';
import ClaimAssistant from '../components/ClaimAssistant.jsx';
import KycCard from '../components/KycCard.jsx';

const TABS = [['Policies', 'shield'], ['Claims', 'claim'], ['Payments', 'card'], ['Notifications', 'bell'], ['Profile', 'user']];
const CLAIM_STEPS = { SUBMITTED: 1, FLAGGED: 1, APPROVED: 2, REJECTED: 2, SETTLED: 3 };
const AI_VERDICT = { LIKELY_ELIGIBLE: ['Looks eligible', 'ok'], NEEDS_MORE_INFO: ['More information needed', 'warn'], NOT_ELIGIBLE: ['May not be covered', 'bad'] };
const pretty = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(ms).toLocaleDateString();
};

/** AI pre-check and uploaded documents on a claim (customer view; the final decision is the agent's). */
function ClaimAiSummary({ claim }) {
  const a = claim.ai_assessment;
  if (!a && !claim.documents?.length) return null;
  const [label, cls] = AI_VERDICT[a?.verdict] || [];
  return (
    <div className="ai-summary">
      {a && <p className="small" style={{ margin: 0 }}><span className={`ai-pill ${cls}`}>AI pre-check: {label}</span> {a.customer_message}</p>}
      {claim.documents?.length > 0 && (
        <div className="chips" style={{ marginTop: '.5rem' }}>
          {claim.documents.map((d) => (
            <button type="button" key={d.id} className="chip doc-chip" onClick={() => openFile(`/claims/${claim.id}/documents/${d.id}`).catch(() => {})}>
              <Icon name="doc" size={14} />{d.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const APPEAL_STATE = { OPEN: ['Appeal under review', 'warn'], UPHELD: ['Appeal upheld', 'ok'], DISMISSED: ['Appeal dismissed', 'bad'] };
const canAddBills = (c) => c.kind !== 'SUPPLEMENTARY' && ['SUBMITTED', 'FLAGGED', 'APPROVED', 'SETTLED'].includes(c.status);
const canAppeal = (c) => !c.appeal && (c.status === 'REJECTED' || (c.status === 'APPROVED' && c.approved_amount < c.claim_amount));

/** Appeal a rejection or partial approval: a reason plus up to 2 new PDFs. A senior reviewer decides. */
function AppealForm({ claim, onDone, onCancel }) {
  const [reason, setReason] = useState('');
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const docs = await Promise.all(files.map(async (f) => ({ filename: f.name, content_base64: await fileToBase64(f) })));
      await api(`/claims/${claim.id}/appeal`, { method: 'POST', body: { reason, documents: docs } });
      onDone();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  return (
    <form className="form appeal-form" onSubmit={submit}>
      <h4 style={{ margin: 0 }}>Appeal this decision</h4>
      <p className="small muted" style={{ margin: 0 }}>Explain why the decision should change and attach any new documents. A senior reviewer who did not make the first decision will look at it. You can appeal once, within 30 days.</p>
      <label className="field">Why should the decision change?<textarea minLength={20} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The medicines were prescribed by my treating doctor; the prescription is attached." required /></label>
      <label className="field">New documents (PDF, up to 2, optional)
        <input type="file" accept="application/pdf,.pdf" multiple onChange={(e) => setFiles([...e.target.files].slice(0, 2))} />
      </label>
      {error && <div className="alert"><Icon name="alert" size={18} />{errorText(error)}</div>}
      <div style={{ display: 'flex', gap: '.5rem' }}>
        <button type="submit" className="btn primary small" disabled={busy || reason.trim().length < 20}>{busy ? 'Sending… (checking documents)' : 'Send appeal'}</button>
        <button type="button" className="btn small" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export default function Account() {
  const { user } = useAuth();
  const [tab, setTab] = useState('Policies');
  const [data, setData] = useState(null);
  const [claimFor, setClaimFor] = useState(null);
  const [askFor, setAskFor] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [claimAction, setClaimAction] = useState(null); // { id, kind: 'more' | 'appeal' }

  const load = useCallback(async () => {
    try {
      const [p, c, pay, n, profile] = await Promise.all([api('/policies'), api('/claims'), api('/payments'), api('/notifications'), api('/users/me')]);
      setData({ policies: p.items, claims: c.items, payments: pay.items, notifications: n.items, unread: n.unread, profile });
    } catch (err) { setError(err); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const kpis = useMemo(() => {
    if (!data) return null;
    const active = data.policies.filter((p) => p.status === 'ACTIVE');
    return {
      active: active.length,
      cover: active.reduce((a, p) => a + p.sum_insured, 0),
      openClaims: data.claims.filter((c) => ['SUBMITTED', 'FLAGGED', 'APPROVED'].includes(c.status)).length,
      unread: data.unread,
    };
  }, [data]);

  const flash = (msg) => { setNotice(msg); setTimeout(() => setNotice(null), 3500); };
  const markRead = async (id) => { await api(`/notifications/${id}/read`, { method: 'POST' }); load(); };
  const saveProfile = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries([...new FormData(e.target).entries()].filter(([, v]) => v));
    try { await api('/users/me', { method: 'PUT', body }); await load(); setError(null); flash('Profile saved'); } catch (err) { setError(err); }
  };

  if (!data) {
    return <div className="container page">{error ? <div className="alert"><Icon name="alert" />{errorText(error)}</div> : <Skeleton h={110} count={3} />}</div>;
  }
  const counts = { Policies: data.policies.length, Claims: data.claims.length, Payments: data.payments.length, Notifications: data.unread };

  return (
    <div className="container page">
      <div className="dash-head">
        <div>
          <div className="kicker">My account</div>
          <h1 style={{ fontSize: 'clamp(1.7rem,3vw,2.3rem)', margin: 0 }}>Hello, {user.full_name.split(' ')[0]}</h1>
          <p className="muted" style={{ margin: '.3rem 0 0' }}>Here's everything about your cover in one place.</p>
        </div>
        <Link to="/quote/health" className="btn primary"><Icon name="sparkle" size={18} />Buy a new policy</Link>
      </div>

      <div className="grid g4">
        <div className="card kpi"><span className="kicon" style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}><Icon name="shield" /></span><div><b>{kpis.active}</b><span>Active policies</span></div></div>
        <div className="card kpi"><span className="kicon" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="rupee" /></span><div><b>{inr(kpis.cover)}</b><span>Total cover</span></div></div>
        <div className="card kpi"><span className="kicon" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}><Icon name="claim" /></span><div><b>{kpis.openClaims}</b><span>Open claims</span></div></div>
        <div className="card kpi"><span className="kicon" style={{ background: '#f3e8ff', color: '#7c3aed' }}><Icon name="bell" /></span><div><b>{kpis.unread}</b><span>Unread updates</span></div></div>
      </div>

      <div className="tabs" role="tablist">
        {TABS.map(([t, icon]) => (
          <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>
            <Icon name={icon} size={17} />{t}{counts[t] > 0 && <span className="count">{counts[t]}</span>}
          </button>
        ))}
      </div>
      {notice && <div className="alert info" style={{ marginBottom: '1rem' }}><Icon name="check" size={18} />{notice}</div>}
      {error && <div className="alert" style={{ marginBottom: '1rem' }}><Icon name="alert" size={18} />{errorText(error)}</div>}

      {tab === 'Policies' && (data.policies.length === 0
        ? <div className="card"><Empty icon={<Icon name="shield" size={44} />} title="No policies yet">Compare plans and buy your first policy in minutes. <Link to="/quote/health">Get quotes →</Link></Empty></div>
        : <div className="grid">{data.policies.map((p) => {
          const m = CATEGORY_META[p.category];
          const elapsed = p.start_date ? Math.min(100, Math.max(0, ((Date.now() - new Date(p.start_date)) / (new Date(p.end_date) - new Date(p.start_date))) * 100)) : 0;
          return (
            <div key={p.id} className="card">
              <div className="pcard">
                <span className="cat-icon" style={{ background: m.tint, color: m.color, display: 'grid', placeItems: 'center' }}><Icon name={m.icon} size={24} /></span>
                <div className="body">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.6rem', alignItems: 'center' }}><h3 style={{ margin: 0 }}>{p.plan_name}</h3><Badge status={p.status} /></div>
                  <span className="small muted">{p.insurer} · {p.policy_number}</span>
                  <div className="pfacts">
                    <div><span className="muted">Cover</span><b>{inr(p.sum_insured)}</b></div>
                    <div><span className="muted">Premium</span><b>{inr(p.premium)}/yr</b></div>
                    <div><span className="muted">Nominee</span><b>{p.nominee.name}</b></div>
                    {p.end_date && <div><span className="muted">Valid till</span><b>{p.end_date}</b></div>}
                  </div>
                  {p.status === 'ACTIVE' && <div className="progress"><div className="small muted" style={{ marginBottom: 4 }}>Policy term {Math.round(elapsed)}% elapsed</div><div className="meter"><i style={{ width: `${Math.max(elapsed, 2)}%`, background: 'linear-gradient(90deg,var(--brand),var(--brand-2))' }} /></div></div>}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '.5rem' }}>
                  {p.status === 'ACTIVE' && (
                    <button type="button" className="btn" onClick={() => { setClaimFor(claimFor === p.id ? null : p.id); setAskFor(null); }} aria-expanded={claimFor === p.id}>
                      <Icon name="claim" size={17} />{claimFor === p.id ? 'Close claim' : 'File claim'}
                    </button>
                  )}
                  <button type="button" className="btn" onClick={() => { setAskFor(askFor === p.id ? null : p.id); setClaimFor(null); }} aria-expanded={askFor === p.id}><Icon name="sparkle" size={17} />{askFor === p.id ? 'Close assistant' : 'Ask about this policy'}</button>
                </div>
              </div>
              {claimFor === p.id && (
                <AskPanel
                  title={`File a claim on ${p.plan_name}`}
                  subtitle="The assistant asks for each document, checks it, and pre-checks your claim. A claims agent makes the final decision."
                  context={{ policy_id: p.id }}
                  startClaim
                  onClaimFiled={() => { flash('Claim submitted. We will keep you posted.'); load(); }}
                />
              )}
              {askFor === p.id && (
                <AskPanel
                  title={`Ask about ${p.plan_name}`}
                  subtitle={`Answers use ${p.insurer}'s policy wording and your policy ${p.policy_number}.`}
                  context={{ policy_id: p.id }}
                  suggestions={['What is not covered?', 'What are my waiting periods?', 'I want to file a claim']}
                  onClaimFiled={() => { flash('Claim submitted. We will keep you posted.'); load(); }}
                />
              )}
            </div>
          );
        })}</div>)}

      {tab === 'Claims' && (data.claims.length === 0
        ? <div className="card"><Empty icon={<Icon name="claim" size={44} />} title="No claims filed">Open a policy and choose "File claim" if you need to claim.</Empty></div>
        : <div className="grid">{data.claims.map((c) => {
          const stepN = CLAIM_STEPS[c.status];
          return (
            <div key={c.id} className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '.6rem' }}>
                <div>
                  <h3 style={{ margin: 0 }}>{c.kind === 'SUPPLEMENTARY' ? 'Additional bills' : pretty(c.claim_type)} · {inr(c.claim_amount)}</h3>
                  <span className="small muted">{c.claim_number} · policy {c.policy_number} · incident {c.incident_date}
                    {c.parent_claim_number && <> · adds to {c.parent_claim_number}</>}</span>
                </div>
                <Badge status={c.status} />
              </div>
              <div className="timeline">{[1, 2, 3].map((i) => <i key={i} className={i <= stepN ? (c.status === 'REJECTED' && i === 2 ? 'bad' : 'on') : ''} />)}</div>
              <div className="small muted" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}><span>Submitted</span><span>Reviewed</span><span>Settled</span></div>
              {c.approved_amount && <p className="small" style={{ margin: '.7rem 0 0' }}>Approved amount: <b>{inr(c.approved_amount)}</b></p>}
              {c.reviewer_note && <p className="small muted" style={{ margin: '.3rem 0 0' }}>Reviewer note: {c.reviewer_note}</p>}
              <ClaimAiSummary claim={c} />
              {c.supplementary_claims?.length > 0 && (
                <p className="small muted" style={{ margin: '.6rem 0 0' }}>Additional bills: {c.supplementary_claims.map((s) => `${s.claim_number} (${inr(s.claim_amount)}, ${pretty(s.status.toLowerCase())})`).join(' · ')}</p>
              )}
              {c.appeal && (() => {
                const [label, cls] = APPEAL_STATE[c.appeal.status];
                return (
                  <div className="ai-summary">
                    <span className={`ai-pill ${cls}`}>{label}</span>
                    {c.appeal.status !== 'OPEN' && c.appeal.reviewer_note && <span className="small"> {c.appeal.reviewer_note}</span>}
                    {c.appeal.status === 'UPHELD' && c.appeal.decided_amount && <span className="small"> · approved {inr(c.appeal.decided_amount)}</span>}
                  </div>
                );
              })()}
              {(canAddBills(c) || canAppeal(c)) && (
                <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginTop: '.8rem' }}>
                  {canAddBills(c) && <button type="button" className="btn small" onClick={() => setClaimAction(claimAction?.id === c.id && claimAction.kind === 'more' ? null : { id: c.id, kind: 'more' })}><Icon name="doc" size={15} />Add more bills</button>}
                  {canAppeal(c) && <button type="button" className="btn small" onClick={() => setClaimAction(claimAction?.id === c.id && claimAction.kind === 'appeal' ? null : { id: c.id, kind: 'appeal' })}><Icon name="scale" size={15} />Appeal decision</button>}
                </div>
              )}
              {claimAction?.id === c.id && claimAction.kind === 'more' && (
                <div className="ask-a claim-flow" style={{ marginTop: '.8rem' }}>
                  <p className="ask-answer">Have more expenses from this incident, like follow-up visits, medicines or further repairs? Tell me the amount, then upload the bills. I'll check them and send them to the claims team linked to {c.claim_number}.</p>
                  <ClaimAssistant parentClaim={c} onDone={() => { flash('Additional bills submitted.'); load(); }} />
                </div>
              )}
              {claimAction?.id === c.id && claimAction.kind === 'appeal' && (
                <AppealForm claim={c} onCancel={() => setClaimAction(null)} onDone={() => { setClaimAction(null); flash('Appeal sent. A senior reviewer will look at it.'); load(); }} />
              )}
            </div>
          );
        })}</div>)}

      {tab === 'Payments' && (data.payments.length === 0
        ? <div className="card"><Empty icon={<Icon name="card" size={44} />} title="No payments yet" /></div>
        : <div className="card table-card"><div className="table-scroll"><table>
          <thead><tr><th>Reference</th><th>Amount</th><th>Card</th><th>Status</th><th>Date</th></tr></thead>
          <tbody>{data.payments.map((p) => (
            <tr key={p.id}><td className="small"><code>{p.id.slice(0, 16)}…</code></td><td className="nowrap"><b>{inr(p.amount)}</b></td><td className="nowrap">{p.card_brand} •••• {p.card_last4}</td><td><Badge status={p.status} /></td><td className="nowrap small muted">{new Date(p.created_at).toLocaleString()}</td></tr>
          ))}</tbody>
        </table></div></div>)}

      {tab === 'Notifications' && (data.notifications.length === 0
        ? <div className="card"><Empty icon={<Icon name="bell" size={44} />} title="You're all caught up" /></div>
        : <div className="grid">{data.notifications.map((n) => (
          <div key={n.id} className={`card notif ${n.read ? 'read' : ''}`}>
            <span className="dot"><Icon name="bell" size={18} /></span>
            <div style={{ flex: 1 }}><b style={{ color: 'var(--ink)' }}>{n.subject}</b><p className="small" style={{ margin: '.2rem 0' }}>{n.body}</p><span className="small muted">{ago(n.created_at)}</span></div>
            {!n.read && <button className="btn ghost small" onClick={() => markRead(n.id)}>Mark read</button>}
          </div>
        ))}</div>)}

      {tab === 'Profile' && (
        <div className="grid g2">
          <form className="card form" onSubmit={saveProfile}>
            <h3>Personal details</h3>
            <div className="row">
              <label className="field">Full name<input name="full_name" defaultValue={data.profile.full_name || user.full_name} /></label>
              <label className="field">Mobile<input name="phone" defaultValue={data.profile.phone || ''} /></label>
            </div>
            <div className="row">
              <label className="field">Date of birth<input type="date" name="dob" defaultValue={data.profile.dob || ''} /></label>
              <label className="field">Gender<select name="gender" defaultValue={data.profile.gender || ''}><option value="">Select</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></select></label>
            </div>
            <label className="field">Address<input name="address" defaultValue={data.profile.address || ''} /></label>
            <div className="row">
              <label className="field">City<input name="city" defaultValue={data.profile.city || ''} /></label>
              <label className="field">Pincode<input name="pincode" defaultValue={data.profile.pincode || ''} /></label>
            </div>
            <button className="btn blue">Save changes</button>
          </form>
          <KycCard profile={data.profile} onChange={load} />
        </div>
      )}
    </div>
  );
}
