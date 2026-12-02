import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, errorText, inr } from '../api.js';
import Icon, { CATEGORY_META, InsurerLogo } from '../components/Icon.jsx';
import { Skeleton } from '../components/ui.jsx';

const RELATIONS = ['spouse', 'child', 'parent', 'sibling', 'other'];
const fmtCard = (v) => v.replace(/\D/g, '').slice(0, 16).replace(/(\d{4})(?=\d)/g, '$1 ');
const fmtExp = (v) => v.replace(/\D/g, '').slice(0, 4).replace(/^(\d{2})(\d)/, '$1/$2');

function Stepper({ step }) {
  const steps = ['Nominee', 'Payment', 'Policy issued'];
  return (
    <div className="stepper">
      {steps.map((s, i) => (
        <div key={s} style={{ display: 'contents' }}>
          <span className={`stp ${i === step ? 'on' : ''} ${i < step ? 'done' : ''}`}><i>{i < step ? '✓' : i + 1}</i>{s}</span>
          {i < steps.length - 1 && <span className={`stp-line ${i < step ? 'done' : ''}`} />}
        </div>
      ))}
    </div>
  );
}

export default function Checkout() {
  const { quoteId } = useParams();
  const [quote, setQuote] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [paid, setPaid] = useState(null);
  const [nominee, setNominee] = useState({ name: '', relation: 'spouse' });
  const [card, setCard] = useState({ number: '4111 1111 1111 1111', expiry: '12/30', cvv: '', holder: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  // One idempotency key per checkout attempt: double-clicks / retries never double charge.
  const idemKey = useMemo(() => crypto.randomUUID().replaceAll('-', ''), []);

  useEffect(() => { api(`/quotes/${quoteId}`).then(setQuote).catch(setError); }, [quoteId]);

  const run = (fn) => async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try { await fn(); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const createPolicy = run(async () => setPolicy(await api('/policies', { method: 'POST', body: { quote_id: quoteId, nominee } })));
  const pay = run(async () => {
    setPaid(await api('/payments', { method: 'POST', headers: { 'idempotency-key': idemKey }, body: { policy_id: policy.id, card } }));
    setPolicy(await api(`/policies/${policy.id}`));
  });

  if (error && !quote) return <div className="container page"><div className="alert"><Icon name="alert" />{errorText(error)}</div></div>;
  if (!quote) return <div className="container page"><Skeleton h={320} /></div>;
  if (quote.expired) {
    return (
      <div className="container page"><div className="card center" style={{ maxWidth: 520, margin: '0 auto' }}>
        <Icon name="clock" size={40} className="muted" /><h2>This quote has expired</h2>
        <p className="muted">Quotes are locked for 30 minutes. Get a fresh price in a few seconds.</p>
        <Link className="btn blue" to={`/quote/${quote.category}`}>Get a new quote</Link>
      </div></div>
    );
  }

  const meta = CATEGORY_META[quote.category];
  let step = 0;
  if (policy) step = policy.status === 'ACTIVE' ? 2 : 1;

  return (
    <div className="container page">
      <Stepper step={step} />
      <div className="checkout">
        <div>
          {step === 0 && (
            <form className="card form" onSubmit={createPolicy}>
              <h2>Who should receive the benefit?</h2>
              <p className="muted" style={{ marginTop: '-.4rem' }}>Your nominee receives the claim amount if something happens to you.</p>
              <label className="field" htmlFor="nominee-name">Nominee full name<input id="nominee-name" value={nominee.name} onChange={(e) => setNominee({ ...nominee, name: e.target.value })} required minLength={2} placeholder="Asha Kumar" /></label>
              <div className="field">Relationship
                <div className="seg">{RELATIONS.map((r) => <button type="button" key={r} className={nominee.relation === r ? 'on' : ''} onClick={() => setNominee({ ...nominee, relation: r })}>{r[0].toUpperCase() + r.slice(1)}</button>)}</div>
              </div>
              {error && <div className="alert"><Icon name="alert" size={18} />{errorText(error)}</div>}
              <button type="submit" className="btn primary lg" disabled={busy}>{busy ? 'Saving…' : 'Continue to payment'} <Icon name="arrow" size={18} /></button>
            </form>
          )}

          {step === 1 && (
            <form className="card form" onSubmit={pay}>
              <h2>Secure payment</h2>
              <div className="card-visual" aria-hidden="true">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><span className="chipx" /><b>VISA</b></div>
                <div className="num">{card.number || '•••• •••• •••• ••••'}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem' }}>
                  <span>{card.holder.toUpperCase() || 'CARD HOLDER'}</span><span>{card.expiry || 'MM/YY'}</span>
                </div>
              </div>
              <div className="alert info small"><Icon name="card" size={16} />Test cards: 4111 1111 1111 1111 is approved · 4000 0000 0000 0002 is declined.</div>
              <label className="field" htmlFor="cc-number">Card number<input id="cc-number" inputMode="numeric" value={card.number} onChange={(e) => setCard({ ...card, number: fmtCard(e.target.value) })} autoComplete="cc-number" required /></label>
              <div className="row">
                <label className="field" htmlFor="cc-exp">Expiry<input id="cc-exp" inputMode="numeric" placeholder="MM/YY" value={card.expiry} onChange={(e) => setCard({ ...card, expiry: fmtExp(e.target.value) })} autoComplete="cc-exp" required /></label>
                <label className="field" htmlFor="cc-cvv">CVV<input id="cc-cvv" type="password" inputMode="numeric" value={card.cvv} onChange={(e) => setCard({ ...card, cvv: e.target.value.replace(/\D/g, '').slice(0, 4) })} autoComplete="cc-csc" required /></label>
              </div>
              <label className="field" htmlFor="cc-name">Name on card<input id="cc-name" value={card.holder} onChange={(e) => setCard({ ...card, holder: e.target.value })} autoComplete="cc-name" required /></label>
              {error && <div className="alert"><Icon name="alert" size={18} />{errorText(error)}</div>}
              <button type="submit" className="btn primary lg" disabled={busy}><Icon name="lock" size={18} />{busy ? 'Processing payment…' : `Pay ${inr(policy.premium)}`}</button>
              <p className="small muted" style={{ margin: 0 }}>Your card number and CVV are never stored, only the last 4 digits.</p>
            </form>
          )}

          {step === 2 && (
            <div className="card center" style={{ padding: '2.6rem 1.6rem' }}>
              <div className="success-ring"><Icon name="check" size={42} stroke={2.6} /></div>
              <h2>You're covered!</h2>
              <p className="muted">Policy <b style={{ color: 'var(--ink)' }}>{policy.policy_number}</b> is active from {policy.start_date} to {policy.end_date}.</p>
              {paid && <p className="small muted">Paid {inr(paid.amount)} with {paid.card_brand} •••• {paid.card_last4} · ref {paid.id}</p>}
              <div style={{ display: 'flex', gap: '.7rem', justifyContent: 'center', flexWrap: 'wrap', marginTop: '1.2rem' }}>
                <Link className="btn blue" to="/account">View my policies</Link>
                <Link className="btn" to="/">Back to home</Link>
              </div>
            </div>
          )}
        </div>

        <aside className="card summary">
          <div style={{ display: 'flex', gap: '.8rem', alignItems: 'center', marginBottom: '1rem' }}>
            <InsurerLogo name={quote.insurer} size={48} />
            <div><h3 style={{ margin: 0 }}>{quote.plan_name}</h3><span className="small muted">{quote.insurer}</span></div>
          </div>
          <span className="badge" style={{ background: meta.tint, color: meta.color }}>{meta.label} insurance</span>
          <div style={{ marginTop: '1rem' }}>
            <div className="sum-row"><span className="muted">Cover</span><b>{inr(quote.sum_insured)}</b></div>
            <div className="sum-row"><span className="muted">Base premium</span><span>{inr(quote.base_premium)}</span></div>
            <div className="sum-row"><span className="muted">GST (18%)</span><span>{inr(quote.gst)}</span></div>
            {nominee.name && <div className="sum-row"><span className="muted">Nominee</span><span>{nominee.name}</span></div>}
          </div>
          <div className="sum-total"><span className="muted">Total / year</span><b>{inr(quote.total_premium)}</b></div>
          <div className="alert info small" style={{ marginTop: '1rem' }}><Icon name="shield" size={16} />15-day free-look period: cancel for a full refund.</div>
        </aside>
      </div>
    </div>
  );
}
