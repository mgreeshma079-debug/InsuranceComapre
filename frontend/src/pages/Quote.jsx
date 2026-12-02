import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useNavigate, useParams } from 'react-router-dom';
import { api, errorText, inr } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon, { CATEGORY_META, InsurerLogo, Stars } from '../components/Icon.jsx';
import { Empty, Skeleton } from '../components/ui.jsx';
import AskPanel from '../components/AskPanel.jsx';

const ASK_SUGGESTIONS = {
  health: ['Which plans cover maternity?', 'Is there a room rent limit?', 'When are pre-existing diseases covered?'],
  life: ['What riders are available?', 'What happens if I miss a premium?', 'Is suicide covered?'],
  motor: ['What does zero depreciation cover?', 'Is engine damage from flooding covered?', 'How does no-claim bonus work?'],
  travel: ['Are adventure sports covered?', 'What if my baggage is delayed?', 'Is trip cancellation covered?'],
};

const lakh = (n) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(n % 1e7 ? 1 : 0)} Cr` : `₹${n / 1e5} L`);

const FORMS = {
  health: [
    { name: 'age', label: 'Age of eldest member', type: 'range', min: 18, max: 80, def: 32, fmt: (v) => `${v} yrs` },
    { name: 'members', label: 'Members to insure', type: 'seg', options: [1, 2, 3, 4, 5, 6].map((n) => [n, String(n)]), def: 2 },
    { name: 'sum_insured', label: 'Sum insured', type: 'seg', options: [300000, 500000, 1000000, 2500000, 10000000].map((n) => [n, lakh(n)]), def: 1000000 },
    { name: 'city_tier', label: 'City', type: 'seg', options: [[1, 'Metro'], [2, 'Tier 2'], [3, 'Tier 3']], def: 1 },
    { name: 'smoker', label: 'Any member smokes', type: 'toggle', def: false },
    { name: 'pre_existing_disease', label: 'Pre-existing disease', type: 'toggle', def: false },
  ],
  life: [
    { name: 'age', label: 'Your age', type: 'range', min: 18, max: 65, def: 30, fmt: (v) => `${v} yrs` },
    { name: 'cover_amount', label: 'Life cover', type: 'seg', options: [5000000, 10000000, 20000000, 50000000].map((n) => [n, lakh(n)]), def: 10000000 },
    { name: 'term_years', label: 'Policy term', type: 'range', min: 5, max: 40, def: 30, fmt: (v) => `${v} yrs` },
    { name: 'smoker', label: 'Smoker / tobacco user', type: 'toggle', def: false },
  ],
  motor: [
    { name: 'vehicle_type', label: 'Vehicle', type: 'seg', options: [['car', 'Car'], ['bike', 'Two-wheeler']], def: 'car' },
    { name: 'vehicle_value', label: 'Vehicle value', type: 'range', min: 50000, max: 3000000, step: 10000, def: 800000, fmt: (v) => inr(v) },
    { name: 'vehicle_age_years', label: 'Vehicle age', type: 'range', min: 0, max: 15, def: 2, fmt: (v) => (v ? `${v} yrs` : 'New') },
    { name: 'ncb_percent', label: 'No-claim bonus', type: 'seg', options: [0, 20, 25, 35, 45, 50].map((n) => [n, `${n}%`]), def: 0 },
  ],
  travel: [
    { name: 'region', label: 'Destination', type: 'seg', options: [['asia', 'Asia'], ['europe', 'Europe'], ['usa', 'USA'], ['worldwide', 'World']], def: 'europe' },
    { name: 'days', label: 'Trip length', type: 'range', min: 1, max: 180, def: 10, fmt: (v) => `${v} day${v > 1 ? 's' : ''}` },
    { name: 'travellers', label: 'Travellers', type: 'seg', options: [1, 2, 3, 4, 5, 6].map((n) => [n, String(n)]), def: 2 },
    { name: 'max_age', label: 'Age of eldest traveller', type: 'range', min: 1, max: 85, def: 35, fmt: (v) => `${v} yrs` },
  ],
};
const SORTS = { price: (a, b) => a.total_premium - b.total_premium, csr: (a, b) => b.claim_settlement_ratio - a.claim_settlement_ratio, rating: (a, b) => b.rating - a.rating };
const defaults = (cat) => Object.fromEntries((FORMS[cat] || []).map((f) => [f.name, f.def]));

function Field({ f, value, onChange }) {
  if (f.type === 'toggle') {
    return <label className="toggle"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />{f.label}</label>;
  }
  if (f.type === 'seg') {
    return (
      <div className="field">{f.label}
        <div className="seg" role="group" aria-label={f.label}>
          {f.options.map(([v, l]) => <button type="button" key={v} className={value === v ? 'on' : ''} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>)}
        </div>
      </div>
    );
  }
  return (
    <div className="field">
      <div className="range-head"><span>{f.label}</span><b>{f.fmt(value)}</b></div>
      <input type="range" min={f.min} max={f.max} step={f.step || 1} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={f.label} />
    </div>
  );
}

function CompareModal({ quotes, onClose, onBuy }) {
  const best = (key, dir) => {
    const vals = quotes.map((q) => q[key]);
    return dir === 'min' ? Math.min(...vals) : Math.max(...vals);
  };
  const rows = [
    ['Annual premium', 'total_premium', 'min', (q) => inr(q.total_premium)],
    ['Cover', 'sum_insured', 'max', (q) => inr(q.sum_insured)],
    ['Claim settlement', 'claim_settlement_ratio', 'max', (q) => `${q.claim_settlement_ratio}%`],
    ['Customer rating', 'rating', 'max', (q) => `★ ${q.rating}`],
  ];
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Compare plans" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><h3 style={{ margin: 0 }}>Compare {quotes.length} plans</h3><button className="btn ghost" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
        <div className="table-scroll">
          <table className="cmp">
            <thead><tr><th />{quotes.map((q) => <th key={q.quote_id} style={{ textAlign: 'center' }}><InsurerLogo name={q.insurer} size={38} /><div style={{ color: 'var(--ink)', marginTop: '.4rem' }}>{q.plan_name}</div><div className="small muted">{q.insurer}</div></th>)}</tr></thead>
            <tbody>
              {rows.map(([label, key, dir, show]) => (
                <tr key={key}><th>{label}</th>{quotes.map((q) => <td key={q.quote_id} className={q[key] === best(key, dir) ? 'win' : ''}>{show(q)}</td>)}</tr>
              ))}
              <tr><th>Key features</th>{quotes.map((q) => <td key={q.quote_id} className="small">{q.features.join(' · ')}</td>)}</tr>
              <tr><th />{quotes.map((q) => <td key={q.quote_id}><button className="btn primary" onClick={() => onBuy(q)}>Buy</button></td>)}</tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// Remount per category so form state never mixes fields of two products.
export default function Quote() {
  const { category } = useParams();
  return <QuoteForCategory key={category} category={category} />;
}

function QuoteForCategory({ category }) {
  const meta = CATEGORY_META[category];
  const { user } = useAuth();
  const navigate = useNavigate();
  const [values, setValues] = useState(() => defaults(category));
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [sort, setSort] = useState('price');
  const [compare, setCompare] = useState([]);
  const [showCompare, setShowCompare] = useState(false);
  const reqId = useRef(0);

  // Live quotes: re-price (debounced) whenever an input changes.
  useEffect(() => {
    if (!meta) return undefined;
    const id = ++reqId.current;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await api('/quotes', { method: 'POST', body: { category, ...values } });
        if (id === reqId.current) { setResult(r); setError(null); }
      } catch (err) {
        if (id === reqId.current) setError(err);
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [category, values, meta]);

  const quotes = useMemo(() => (result ? [...result.quotes].sort(SORTS[sort]) : []), [result, sort]);
  const cheapest = result?.quotes.length ? Math.min(...result.quotes.map((q) => q.total_premium)) : 0;
  const priciest = result?.quotes.length ? Math.max(...result.quotes.map((q) => q.total_premium)) : 0;
  const bestValue = useMemo(() => {
    if (!result?.quotes.length) return null;
    // simple value score: claim ratio + rating, penalised by relative price
    return [...result.quotes].sort((a, b) => (b.claim_settlement_ratio / 10 + b.rating - (b.total_premium / cheapest) * 2)
      - (a.claim_settlement_ratio / 10 + a.rating - (a.total_premium / cheapest) * 2))[0].quote_id;
  }, [result, cheapest]);

  if (!meta) return <div className="container page"><Empty title="Unknown product">Choose Health, Term Life, Motor or Travel.</Empty></div>;

  const toggle = (id) => setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-3)));
  const buy = (q) => navigate(user ? `/checkout/${q.quote_id}` : `/login?next=${encodeURIComponent(`/checkout/${q.quote_id}`)}`);
  const compared = quotes.filter((q) => compare.includes(q.quote_id));

  return (
    <>
      <section className="quote-hero">
        <div className="container">
          <h1><span className="cat-icon" style={{ background: meta.tint, color: meta.color, width: 48, height: 48 }}><Icon name={meta.icon} size={26} /></span>{meta.label} insurance</h1>
          <p>{meta.blurb}. Adjust the details and prices update instantly.</p>
          <div className="cat-tabs">
            {Object.entries(CATEGORY_META).map(([id, m]) => <NavLink key={id} to={`/quote/${id}`}><Icon name={m.icon} size={16} />{m.label}</NavLink>)}
          </div>
        </div>
      </section>

      <div className="container">
        <div className="quote-layout">
          <aside className="card quote-form">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: '.5rem' }}><Icon name="user" size={18} />Your details</h3>
            <div className="form" style={{ marginTop: '1rem' }}>
              {FORMS[category].map((f) => <Field key={f.name} f={f} value={values[f.name]} onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))} />)}
            </div>
            <div className="alert info small" style={{ marginTop: '1.2rem' }}><Icon name="lock" size={16} />Prices are calculated on our servers and locked for 30 minutes.</div>
          </aside>

          <section>
            <div className="results-head">
              <div>
                <b style={{ color: 'var(--ink)' }}>{loading && !result ? 'Finding the best plans…' : `${quotes.length} plans found`}</b>
                {cheapest > 0 && priciest > cheapest && <div className="small muted">Save up to <b style={{ color: 'var(--ok)' }}>{inr(priciest - cheapest)}</b> a year by choosing the right plan</div>}
              </div>
              <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: '.5rem' }}>
                <Icon name="sort" size={16} />Sort
                <select value={sort} onChange={(e) => setSort(e.target.value)}>
                  <option value="price">Lowest premium</option>
                  <option value="csr">Claim settlement ratio</option>
                  <option value="rating">Customer rating</option>
                </select>
              </label>
            </div>

            {error && <div className="alert" style={{ marginBottom: '1rem' }}><Icon name="alert" />{errorText(error)}</div>}
            {!result && loading && <Skeleton h={170} count={3} />}
            {result && quotes.length === 0 && <div className="card"><Empty title="No plans match" icon={<Icon name="shield" size={40} />}>Try a lower sum insured or a different age.</Empty></div>}

            <div style={{ opacity: loading && result ? 0.55 : 1, transition: 'opacity .2s' }}>
              {quotes.map((q, i) => (
                <article key={q.quote_id} className={`card hover qcard ${q.quote_id === bestValue ? 'best' : ''}`} style={{ animationDelay: `${i * 60}ms` }}>
                  {q.quote_id === bestValue && <span className="ribbon"><Icon name="star" size={12} fill="currentColor" />Best value</span>}
                  <div>
                    <div className="qcard-head">
                      <InsurerLogo name={q.insurer} size={48} />
                      <div><h3>{q.plan_name}</h3><span className="small muted">{q.insurer}</span></div>
                    </div>
                    <div className="qmeta">
                      <div><span className="muted">Cover</span><b>{inr(q.sum_insured)}</b></div>
                      <div><span className="muted">Claims settled</span><b>{q.claim_settlement_ratio}%</b><div className="meter" style={{ marginTop: 4 }}><i style={{ width: `${q.claim_settlement_ratio}%` }} /></div></div>
                      <div><span className="muted">Rating</span><Stars value={q.rating} /></div>
                    </div>
                    <div className="chips">{q.features.map((f) => <span key={f} className="chip"><Icon name="check" size={13} />{f}</span>)}</div>
                  </div>
                  <div className="qprice">
                    <span className="small muted">{q.total_premium === cheapest ? 'Lowest price' : 'Annual premium'}</span>
                    <div className="amt">{inr(q.total_premium)}<small>/yr</small></div>
                    <span className="small muted">≈ {inr(q.total_premium / 12)}/month · incl. GST {inr(q.gst)}</span>
                    <button className="btn primary block" onClick={() => buy(q)}>Buy now <Icon name="arrow" size={16} /></button>
                    <label className="compare-check"><input type="checkbox" checked={compare.includes(q.quote_id)} onChange={() => toggle(q.quote_id)} />Add to compare</label>
                  </div>
                </article>
              ))}
            </div>

            <AskPanel
              key={category}
              title={`Ask about these ${meta.label.toLowerCase()} plans`}
              subtitle="Answers come from each plan's policy wording, with the clause cited."
              context={{ category }}
              plans={[...new Map((result?.quotes || []).map((q) => [q.plan_id, { id: q.plan_id, label: `${q.plan_name} · ${q.insurer}` }])).values()]}
              suggestions={ASK_SUGGESTIONS[category] || []}
            />
          </section>
        </div>
      </div>

      {compared.length > 0 && (
        <div className="tray">
          <span style={{ display: 'flex', paddingLeft: 8 }}>{compared.map((q) => <InsurerLogo key={q.quote_id} name={q.insurer} size={36} />)}</span>
          <span className="small">{compared.length}/3 selected</span>
          <button className="btn primary" disabled={compared.length < 2} onClick={() => setShowCompare(true)}><Icon name="compare" size={16} />Compare</button>
          <button className="btn ghost" style={{ color: '#c9d6f5' }} onClick={() => setCompare([])} aria-label="Clear"><Icon name="close" size={18} /></button>
        </div>
      )}
      {showCompare && compared.length >= 2 && <CompareModal quotes={compared} onClose={() => setShowCompare(false)} onBuy={buy} />}
    </>
  );
}
