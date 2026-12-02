import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText, inr } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon, { CATEGORY_META } from '../components/Icon.jsx';
import { Badge, Empty, Skeleton } from '../components/ui.jsx';
import AskPanel from '../components/AskPanel.jsx';

const TABS = [['Policies', 'shield'], ['Claims', 'claim'], ['Payments', 'card'], ['Notifications', 'bell'], ['Profile', 'user']];
const CLAIM_TYPES = ['hospitalisation', 'accident', 'theft', 'death', 'trip_cancellation', 'medical_emergency', 'other'];
const CLAIM_STEPS = { SUBMITTED: 1, FLAGGED: 1, APPROVED: 2, REJECTED: 2, SETTLED: 3 };
const today = () => new Date().toISOString().slice(0, 10);
const pretty = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(ms).toLocaleDateString();
};

function ClaimForm({ policy, onDone, onCancel }) {
  const [form, setForm] = useState({ claim_type: 'hospitalisation', incident_date: today(), claim_amount: '', description: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/claims', { method: 'POST', body: { ...form, policy_id: policy.id, claim_amount: Number(form.claim_amount) } });
      onDone();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  const f = (k) => ({ id: `claim-${k}-${policy.id}`, value: form[k], onChange: (e) => setForm({ ...form, [k]: e.target.value }) });
  return (
    <form className="form" onSubmit={submit} style={{ marginTop: '1.2rem', paddingTop: '1.2rem', borderTop: '1px dashed var(--line)' }}>
      <h3>File a claim</h3>
      <div className="row">
        <label className="field">Claim type<select {...f('claim_type')}>{CLAIM_TYPES.map((t) => <option key={t} value={t}>{pretty(t)}</option>)}</select></label>
        <label className="field">Incident date<input type="date" min={policy.start_date} max={today()} {...f('incident_date')} required /></label>
        <label className="field">Amount (₹) <small>max {inr(policy.sum_insured)}</small><input type="number" min="1" max={policy.sum_insured} {...f('claim_amount')} required /></label>
      </div>
      <label className="field">What happened?<textarea minLength={10} placeholder="Describe the incident, hospital / garage name, documents you have…" {...f('description')} required /></label>
      {error && <div className="alert"><Icon name="alert" size={18} />{errorText(error)}</div>}
      <div style={{ display: 'flex', gap: '.6rem' }}>
        <button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit claim'}</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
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
  const [pan, setPan] = useState('');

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
  const doKyc = async (e) => {
    e.preventDefault();
    try { await api('/users/me/kyc', { method: 'POST', body: { pan } }); await load(); setError(null); flash('KYC verified'); } catch (err) { setError(err); }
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
                  {p.status === 'ACTIVE' && claimFor !== p.id && <button className="btn" onClick={() => setClaimFor(p.id)}><Icon name="claim" size={17} />File claim</button>}
                  <button className="btn" onClick={() => setAskFor(askFor === p.id ? null : p.id)} aria-expanded={askFor === p.id}><Icon name="sparkle" size={17} />{askFor === p.id ? 'Close assistant' : 'Ask about this policy'}</button>
                </div>
              </div>
              {claimFor === p.id && <ClaimForm policy={p} onCancel={() => setClaimFor(null)} onDone={() => { setClaimFor(null); setTab('Claims'); flash('Claim submitted. We will keep you posted.'); load(); }} />}
              {askFor === p.id && (
                <AskPanel
                  title={`Ask about ${p.plan_name}`}
                  subtitle={`Answers use ${p.insurer}'s policy wording and your policy ${p.policy_number}.`}
                  context={{ policy_id: p.id }}
                  suggestions={['What is not covered?', 'What are my waiting periods?', 'Which documents do I need to claim?']}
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
                <div><h3 style={{ margin: 0 }}>{pretty(c.claim_type)} · {inr(c.claim_amount)}</h3><span className="small muted">{c.claim_number} · policy {c.policy_number} · incident {c.incident_date}</span></div>
                <Badge status={c.status} />
              </div>
              <div className="timeline">{[1, 2, 3].map((i) => <i key={i} className={i <= stepN ? (c.status === 'REJECTED' && i === 2 ? 'bad' : 'on') : ''} />)}</div>
              <div className="small muted" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}><span>Submitted</span><span>Reviewed</span><span>Settled</span></div>
              {c.approved_amount && <p className="small" style={{ margin: '.7rem 0 0' }}>Approved amount: <b>{inr(c.approved_amount)}</b></p>}
              {c.reviewer_note && <p className="small muted" style={{ margin: '.3rem 0 0' }}>Reviewer note: {c.reviewer_note}</p>}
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
          <form className="card form" onSubmit={doKyc}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h3 style={{ margin: 0 }}>KYC verification</h3><Badge status={data.profile.kyc_status} /></div>
            <p className="muted small">KYC is mandatory for claims above ₹1 lakh. Your PAN is stored securely and always shown masked.</p>
            {data.profile.pan ? (
              <div className="alert info"><Icon name="check" size={18} />PAN on file: <b>{data.profile.pan}</b></div>
            ) : (
              <>
                <label className="field">PAN number<input value={pan} onChange={(e) => setPan(e.target.value.toUpperCase())} placeholder="ABCDE1234F" maxLength={10} /></label>
                <small className="muted">Fill in your name and date of birth first.</small>
                <button className="btn primary">Verify KYC</button>
              </>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
