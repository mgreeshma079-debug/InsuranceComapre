import { useCallback, useEffect, useState } from 'react';
import { api, errorText, openFile } from '../api.js';
import Icon from './Icon.jsx';

const CHECK = (v) => (v === true ? 'matches' : v === false ? 'does NOT match' : 'not found');

/** KYC documents the automatic check could not clear. An agent or admin looks at the PDF and decides. */
export default function KycReviews() {
  const [items, setItems] = useState(null);
  const [notes, setNotes] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => api('/users/kyc/reviews').then((d) => setItems(d.items)).catch(setError), []);
  useEffect(() => { load(); }, [load]);

  async function decide(p, decision) {
    const note = (notes[p.user_id] || '').trim() || (decision === 'VERIFIED' ? 'Document checked manually' : 'Document does not match the profile');
    setBusy(p.user_id); setError(null);
    // document_id ties the decision to the PDF on screen: if the customer replaced it meanwhile, the server refuses.
    try { await api(`/users/kyc/${p.user_id}/decision`, { method: 'POST', body: { decision, note, document_id: p.document?.id } }); await load(); } catch (err) { setError(err); await load(); } finally { setBusy(null); }
  }

  return (
    <section className="card" style={{ marginTop: '1.4rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '.6rem' }}>
        <h3 style={{ margin: 0 }}>KYC reviews</h3>
        <span className="small muted">{items ? `${items.length} waiting` : 'Loading…'}</span>
      </div>
      <p className="small muted">ID proofs the automatic check could not clear (PAN, name or date of birth mismatch, unclear document, or suspicious text). You make the final decision.</p>
      {error && <div className="alert"><Icon name="alert" size={18} />{errorText(error)}</div>}
      {items?.length === 0 && <p className="small muted">Nothing waiting.</p>}
      <div className="grid">
        {items?.map((p) => {
          const r = p.document?.result;
          return (
            <div key={p.user_id} className="ai-review">
              <div className="ai-review-head">
                <b>{p.full_name || p.email}</b>
                <span className="small muted">DOB {p.dob || '—'} · PAN {p.pan || '—'} · {r?.doc_type === 'aadhaar' ? 'Aadhaar' : 'PAN card'}</span>
              </div>
              {r && (
                <ul className="ai-list">
                  <li>PAN on document {CHECK(r.checks?.pan_match)} · date of birth {CHECK(r.checks?.dob_match)}{r.checks?.injection ? ' · contains instruction-like text' : ''}</li>
                  {r.ai && <li>AI: {r.ai.is_identity_document ? 'identity document' : 'not an identity document'} ({r.ai.document_type}); name on document "{r.ai.name_on_document || '—'}" {r.ai.name_matches ? 'matches' : 'does not match'}</li>}
                  {r.ai?.issues?.map((i) => <li key={i}>{i}</li>)}
                  {r.ai_error && <li>AI check unavailable ({r.ai_error}). Please check manually.</li>}
                </ul>
              )}
              <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginTop: '.6rem' }}>
                {p.document && <button type="button" className="btn ghost small" onClick={() => openFile(`/users/kyc/${p.user_id}/document`).catch(setError)}>View PDF</button>}
                <input style={{ flex: '1 1 200px' }} placeholder="Note (optional)" value={notes[p.user_id] || ''} onChange={(e) => setNotes({ ...notes, [p.user_id]: e.target.value })} aria-label="KYC note" />
                <button type="button" className="btn blue small" disabled={busy === p.user_id} onClick={() => decide(p, 'VERIFIED')}><Icon name="check" size={15} />Verify</button>
                <button type="button" className="btn danger small" disabled={busy === p.user_id} onClick={() => decide(p, 'REJECTED')}><Icon name="close" size={15} />Ask for a new document</button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
