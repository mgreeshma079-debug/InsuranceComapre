import { useEffect, useState } from 'react';
import { api } from '../api.js';
import Icon from './Icon.jsx';

const SOURCES = [['/rag/guardrails', 'AI assistant'], ['/claims/guardrails', 'Claims'], ['/users/guardrails', 'KYC']];
const SEVERITY = { block: ['Blocked', 'bad'], warn: ['Warning', 'warn'], info: ['Info', 'ok'] };
const pretty = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());

/** Admin view of every guardrail hit in the last 30 days, merged from the services that record them. */
export default function GuardrailDashboard() {
  const [data, setData] = useState(null);

  useEffect(() => {
    Promise.all(SOURCES.map(([path, label]) => api(path).then((d) => ({ ...d, label })).catch(() => ({ label, error: true, by_rule: [], recent: [], total: 0 }))))
      .then(setData);
  }, []);

  if (!data) return <section className="card" style={{ marginTop: '1.4rem' }}><h3>Guardrails</h3><p className="muted small">Loading…</p></section>;
  const rules = data.flatMap((s) => s.by_rule.map((r) => ({ ...r, source: s.label }))).sort((a, b) => b.count - a.count);
  const recent = data.flatMap((s) => s.recent.map((r) => ({ ...r, source: s.label }))).sort((a, b) => b.created_at - a.created_at).slice(0, 25);
  const total = data.reduce((a, s) => a + s.total, 0);
  const blocked = rules.filter((r) => r.severity === 'block').reduce((a, r) => a + r.count, 0);

  return (
    <section className="card" style={{ marginTop: '1.4rem' }}>
      <h3 style={{ marginTop: 0 }}>Guardrails <span className="small muted">last 30 days</span></h3>
      <div className="grid g4" style={{ marginBottom: '1rem' }}>
        <div className="kpi"><span className="kicon" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="shield" /></span><div><b>{total}</b><span>Guardrail hits</span></div></div>
        <div className="kpi"><span className="kicon" style={{ background: 'var(--bad-soft)', color: 'var(--bad)' }}><Icon name="close" /></span><div><b>{blocked}</b><span>Requests blocked</span></div></div>
        {data.map((s) => (
          <div key={s.label} className="kpi"><span className="kicon" style={{ background: 'var(--bg)', color: 'var(--muted)' }}><Icon name={s.error ? 'alert' : 'check'} /></span><div><b>{s.error ? '—' : s.total}</b><span>{s.label}{s.error ? ' (unavailable)' : ''}</span></div></div>
        ))}
      </div>
      {rules.length === 0 ? <p className="small muted">No guardrail hits yet.</p> : (
        <div className="table-scroll"><table>
          <thead><tr><th>Rule</th><th>Where</th><th>Type</th><th>Count</th></tr></thead>
          <tbody>{rules.map((r) => {
            const [label, cls] = SEVERITY[r.severity] || [r.severity, 'warn'];
            return <tr key={`${r.source}-${r.rule}-${r.severity}`}><td>{pretty(r.rule)}</td><td className="small">{r.source}</td><td><span className={`ai-pill ${cls}`}>{label}</span></td><td><b>{r.count}</b></td></tr>;
          })}</tbody>
        </table></div>
      )}
      {recent.length > 0 && (
        <details style={{ marginTop: '1rem' }}>
          <summary className="small">Latest {recent.length} events</summary>
          <ul className="ai-list">{recent.map((e, i) => (
            <li key={`${e.created_at}-${i}`}><span className="muted small">{new Date(e.created_at).toLocaleString()}</span> · {e.source}: <b>{pretty(e.rule)}</b>{e.detail ? <span className="muted small"> ({e.detail})</span> : null}</li>
          ))}</ul>
        </details>
      )}
    </section>
  );
}
