import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../api.js';
import Icon, { CATEGORY_META, InsurerLogo, Stars } from '../components/Icon.jsx';
import { CountUp, Skeleton } from '../components/ui.jsx';

const FEATURES = [
  { icon: 'scale', title: 'Unbiased comparison', text: 'Every plan is priced with the same inputs and sorted by what you pay, with no sponsored rankings.' },
  { icon: 'bolt', title: 'Quotes in seconds', text: 'Our rating engine prices every matching plan instantly, GST included. No calls and no spam.' },
  { icon: 'lock', title: 'Bank-grade security', text: 'Encrypted sessions, and card numbers are never stored. You see your data and nobody else does.' },
  { icon: 'headset', title: 'Claims support', text: 'File claims online and track every step from review to settlement in your dashboard.' },
];
const STEPS = [
  { title: 'Tell us about you', text: 'Age, cover amount or vehicle details. It takes under a minute.' },
  { title: 'Compare plans', text: 'Premiums, claim settlement ratios, ratings and features side by side.' },
  { title: 'Buy & relax', text: 'Pay securely and your policy is issued instantly to your account.' },
];

export default function Home() {
  const [cats, setCats] = useState(null);
  const [insurers, setInsurers] = useState([]);
  const [plans, setPlans] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    api('/catalog/categories').then((d) => setCats(d.items)).catch(setError);
    api('/catalog/insurers').then((d) => setInsurers(d.items)).catch(() => null);
    api('/catalog/plans').then((d) => setPlans(d.items)).catch(() => null);
  }, []);

  const stats = useMemo(() => {
    const csr = plans.map((p) => p.claim_settlement_ratio).filter(Boolean);
    return {
      plans: plans.length,
      insurers: insurers.length,
      bestCsr: csr.length ? Math.max(...csr) : 0,
      rating: plans.length ? plans.reduce((a, p) => a + (p.rating || 0), 0) / plans.length : 0,
    };
  }, [plans, insurers]);
  const topPlans = [...plans].sort((a, b) => b.rating - a.rating).slice(0, 3);

  return (
    <>
      <section className="hero">
        <div className="container">
          <div>
            <span className="eyebrow-pill"><Icon name="sparkle" size={15} />Trusted comparison for India</span>
            <h1>Insurance made <em>simple</em>, honest and instant.</h1>
            <p className="lead">Compare health, term life, motor and travel plans from leading insurers. See real claim settlement ratios and buy online in minutes.</p>
            <div style={{ display: 'flex', gap: '.8rem', flexWrap: 'wrap', marginTop: '1.6rem' }}>
              <Link to="/quote/health" className="btn primary lg">Get free quotes <Icon name="arrow" size={18} /></Link>
              <Link to="/quote/life" className="btn lg" style={{ background: 'rgba(255,255,255,.1)', color: '#fff', borderColor: 'rgba(255,255,255,.25)' }}>Term life from ₹490/mo</Link>
            </div>
            <div className="hero-trust">
              <span><Icon name="check" size={16} />No spam calls</span>
              <span><Icon name="check" size={16} />Instant policy issuance</span>
              <span><Icon name="check" size={16} />Free claim assistance</span>
            </div>
          </div>
          <div className="hero-visual" aria-hidden="true">
            <div className="float-card a">
              <div className="fc-row">
                <InsurerLogo name="Cedar Assurance" />
                <div><b style={{ color: 'var(--ink)' }}>Max Shield</b><div className="small muted">Health · ₹10 L cover</div></div>
                <div className="fc-price"><b>₹1,302</b><span className="small muted">/month</span></div>
              </div>
              <div className="small muted" style={{ marginTop: '.7rem' }}>Claim settlement 98.1%</div>
              <div className="meter" style={{ marginTop: '.35rem' }}><i style={{ width: '98%' }} /></div>
            </div>
            <div className="float-card b">
              <div className="fc-row"><span className="cat-icon" style={{ width: 40, height: 40, background: 'var(--ok-soft)', color: 'var(--ok)' }}><Icon name="check" /></span>
                <div><b style={{ color: 'var(--ink)' }}>Policy issued</b><div className="small muted">IC-2026-8F3A21C0</div></div></div>
            </div>
            <div className="float-card c">
              <div className="small muted">You save up to</div>
              <b style={{ font: "800 1.8rem 'Plus Jakarta Sans'", color: 'var(--accent)' }}>38%</b>
              <div className="small muted">vs the most expensive plan</div>
            </div>
          </div>
        </div>
      </section>

      <div className="container cat-strip">
        {error && <div className="alert" style={{ marginBottom: '1rem' }}><Icon name="alert" />Could not reach the API gateway: {errorText(error)}. Is <code>npm run dev</code> running?</div>}
        <div className="grid g4">
          {!cats && <Skeleton h={190} count={4} />}
          {cats?.map((c) => {
            const m = CATEGORY_META[c.id];
            return (
              <Link key={c.id} to={`/quote/${c.id}`} className="card hover cat-card">
                <span className="cat-icon" style={{ background: m.tint, color: m.color }}><Icon name={m.icon} size={28} /></span>
                <h3>{c.name}</h3>
                <span className="muted small">{c.tagline}</span>
                <span className="go">Compare plans <Icon name="arrow" size={16} /></span>
              </Link>
            );
          })}
        </div>
      </div>

      <section className="section">
        <div className="container">
          <div className="stats">
            <div className="stat"><b><CountUp value={stats.insurers} /></b><span>Partner insurers</span></div>
            <div className="stat"><b><CountUp value={stats.plans} /></b><span>Plans to compare</span></div>
            <div className="stat"><b><CountUp value={stats.bestCsr} decimals={1} suffix="%" /></b><span>Best claim settlement ratio</span></div>
            <div className="stat"><b><CountUp value={stats.rating} decimals={1} suffix="/5" /></b><span>Average plan rating</span></div>
          </div>
        </div>
      </section>

      <section className="section" style={{ background: '#fff', borderBlock: '1px solid var(--line)' }}>
        <div className="container">
          <div className="section-head center center">
            <div className="kicker">How it works</div>
            <h2>Covered in three simple steps</h2>
          </div>
          <div className="grid g3 steps">
            {STEPS.map((s) => <div key={s.title} className="card step"><h3>{s.title}</h3><p className="muted">{s.text}</p></div>)}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="section-head">
            <div className="kicker">Why InsureCompare</div>
            <h2>Built for clarity and trust</h2>
            <p className="muted">We show you the numbers that matter: premium, cover, and how often an insurer actually pays claims.</p>
          </div>
          <div className="grid g4">
            {FEATURES.map((f) => (
              <div key={f.title} className="card hover feature">
                <div className="ficon"><Icon name={f.icon} size={22} /></div>
                <h3>{f.title}</h3>
                <p className="muted small">{f.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {topPlans.length > 0 && (
        <section className="section" style={{ paddingTop: 0 }}>
          <div className="container">
            <div className="section-head">
              <div className="kicker">Top rated</div>
              <h2>Most loved plans this month</h2>
            </div>
            <div className="grid g3">
              {topPlans.map((p) => {
                const m = CATEGORY_META[p.category];
                return (
                  <div key={p.id} className="card hover">
                    <div className="partner">
                      <InsurerLogo name={p.insurer} />
                      <div className="meta"><h3 style={{ margin: 0 }}>{p.name}</h3><span className="small muted">{p.insurer}</span></div>
                      <span className="badge" style={{ background: m.tint, color: m.color }}>{m.label}</span>
                    </div>
                    <div style={{ margin: '1rem 0 .6rem' }}><Stars value={p.rating} /></div>
                    <div className="chips">{p.features.slice(0, 3).map((f) => <span key={f} className="chip"><Icon name="check" size={13} />{f}</span>)}</div>
                    <Link to={`/quote/${p.category}`} className="btn block" style={{ marginTop: '1.1rem' }}>Get a quote</Link>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {insurers.length > 0 && (
        <section className="section" style={{ paddingTop: 0 }}>
          <div className="container">
            <div className="section-head">
              <div className="kicker">Our partners</div>
              <h2>Insurers & their claim track record</h2>
            </div>
            <div className="grid g3">
              {insurers.map((i) => (
                <div key={i.insurer} className="card partner">
                  <InsurerLogo name={i.insurer} />
                  <div className="meta">
                    <b style={{ color: 'var(--ink)' }}>{i.insurer}</b>
                    <div className="small muted">{i.plans} plan{i.plans > 1 ? 's' : ''} · {i.avg_csr}% claims settled</div>
                    <div className="meter" style={{ marginTop: '.45rem' }}><i style={{ width: `${i.avg_csr}%` }} /></div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="section" style={{ paddingTop: 0 }}>
        <div className="container">
          <div className="cta-band">
            <div>
              <h2>Protect what matters, today.</h2>
              <p>Compare plans from every partner insurer in under a minute. It's free.</p>
            </div>
            <Link to="/quote/health" className="btn primary lg">Start comparing <Icon name="arrow" size={18} /></Link>
          </div>
        </div>
      </section>
    </>
  );
}
