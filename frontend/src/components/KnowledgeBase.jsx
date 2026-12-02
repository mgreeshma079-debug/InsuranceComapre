import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../api.js';
import Icon from './Icon.jsx';

const DOC_TYPES = ['policy_wording', 'brochure', 'faq', 'claims_guide', 'regulation', 'sop'];
const EMPTY = { title: '', doc_type: 'policy_wording', category: '', plan_id: '', insurer: '', visibility: 'public', text: '' };
const pretty = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());

/** RAG knowledge base: agents can view it, admins can load, upload and remove documents. */
export default function KnowledgeBase({ isAdmin }) {
  const [docs, setDocs] = useState(null);
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    try {
      const [d, s] = await Promise.all([api('/rag/documents'), api('/rag/status')]);
      setDocs(d.items);
      setStatus(s);
    } catch (err) { setError(err); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (fn, msg) => {
    setBusy(true);
    setError(null);
    try { const r = await fn(); setNotice(typeof msg === 'function' ? msg(r) : msg); await load(); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const seed = () => run(() => api('/rag/documents/seed', { method: 'POST' }), (r) => `Sample documents: ${r.added} added, ${r.unchanged} unchanged.`);
  const remove = (d) => run(() => api(`/rag/documents/${d.id}`, { method: 'DELETE' }), `Removed "${d.title}".`);
  const upload = (e) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ''));
    run(() => api('/rag/documents', { method: 'POST', body }), (r) => (r.duplicate ? 'That document is already indexed.' : `Indexed "${r.title}" v${r.version} (${r.chunk_count} sections).`))
      .then(() => setForm(EMPTY));
  };
  const readFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setForm((f) => ({ ...f, text, title: f.title || file.name.replace(/\.(md|txt)$/i, '') }));
  };
  const f = (k) => ({ id: `kb-${k}`, value: form[k], onChange: (e) => setForm({ ...form, [k]: e.target.value }) });

  return (
    <section style={{ marginTop: '2rem' }}>
      <div className="dash-head" style={{ marginBottom: '1rem' }}>
        <div>
          <div className="kicker">AI assistant · knowledge base</div>
          <h2 style={{ margin: 0 }}>Policy documents</h2>
          <p className="muted small" style={{ margin: '.3rem 0 0' }}>
            The assistant answers only from these documents. Internal documents are visible to agents and admins only.
          </p>
        </div>
        {status && (
          <div className="small" style={{ textAlign: 'right' }}>
            <span className={`badge ${status.configured ? 'b-ACTIVE' : 'b-FLAGGED'}`}>{status.configured ? 'Azure AI connected' : 'Azure AI not configured'}</span>
            <div className="muted" style={{ marginTop: 4 }}>
              {status.documents} documents · {status.chunks} sections
              {status.chat_deployment && <> · chat <code>{status.chat_deployment}</code> · embeddings <code>{status.embed_deployment}</code></>}
            </div>
            {status.missing?.length > 0 && <div className="muted">Missing in .env: {status.missing.join(', ')}</div>}
          </div>
        )}
      </div>

      {notice && <div className="alert info" style={{ marginBottom: '1rem' }}><Icon name="check" size={18} />{notice}</div>}
      {error && <div className="alert" style={{ marginBottom: '1rem' }}><Icon name="alert" size={18} />{errorText(error)}</div>}

      <div className={isAdmin ? 'grid g2' : ''} style={{ alignItems: 'start' }}>
        <div className="card table-card">
          <div className="table-scroll"><table>
            <thead><tr><th>Document</th><th>Scope</th><th>Ver.</th><th>Sections</th>{isAdmin && <th />}</tr></thead>
            <tbody>
              {!docs && <tr><td colSpan={5} className="muted">Loading…</td></tr>}
              {docs?.length === 0 && <tr><td colSpan={5} className="muted">No documents yet.{isAdmin && ' Load the samples or upload one.'}</td></tr>}
              {docs?.map((d) => (
                <tr key={d.id}>
                  <td><b style={{ color: 'var(--ink)' }}>{d.title}</b><div className="small muted">{pretty(d.doc_type)}{d.visibility === 'internal' && ' · internal'}</div></td>
                  <td className="small">{d.plan_id || d.category || 'All products'}</td>
                  <td className="small">v{d.version}</td>
                  <td className="small">{d.chunk_count}</td>
                  {isAdmin && <td><button className="btn ghost small" disabled={busy} onClick={() => remove(d)} aria-label={`Remove ${d.title}`}><Icon name="close" size={15} /></button></td>}
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>

        {isAdmin && (
          <form className="card form" onSubmit={upload}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0 }}>Add a document</h3>
              <button type="button" className="btn" disabled={busy} onClick={seed}><Icon name="doc" size={16} />Load sample documents</button>
            </div>
            <label className="field">Title<input {...f('title')} required minLength={3} /></label>
            <div className="row">
              <label className="field">Type<select {...f('doc_type')}>{DOC_TYPES.map((t) => <option key={t} value={t}>{pretty(t)}</option>)}</select></label>
              <label className="field">Visibility<select {...f('visibility')}><option value="public">Public</option><option value="internal">Internal (staff)</option></select></label>
            </div>
            <div className="row">
              <label className="field">Category<select {...f('category')}><option value="">All</option>{['health', 'life', 'motor', 'travel'].map((c) => <option key={c} value={c}>{pretty(c)}</option>)}</select></label>
              <label className="field">Plan ID <small>optional</small><input {...f('plan_id')} placeholder="hlt-aegis-secure" /></label>
            </div>
            <label className="field">File (.md or .txt)<input type="file" accept=".md,.txt,text/plain,text/markdown" onChange={readFile} /></label>
            <label className="field">Text <small>use # headings for sections</small><textarea {...f('text')} required minLength={50} rows={6} /></label>
            <button className="btn primary" disabled={busy}>{busy ? 'Indexing…' : 'Index document'}</button>
          </form>
        )}
      </div>
    </section>
  );
}
