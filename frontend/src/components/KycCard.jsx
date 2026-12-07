import { useRef, useState } from 'react';
import { api, errorText, fileToBase64 } from '../api.js';
import Icon from './Icon.jsx';
import { Badge } from './ui.jsx';

const MAX_MB = 5;
const FRIENDLY = {
  complete_profile_first: 'Please save your full name and date of birth (left) first.',
  pdf_has_no_text: 'This PDF looks like a scanned image. Please upload the digital PDF (for example your e-PAN or the Aadhaar PDF you downloaded).',
  pdf_required: 'Please upload a PDF file.',
  file_too_large: `The file is larger than ${MAX_MB} MB.`,
  pdf_unreadable: 'We could not open this PDF. If it is password protected, please upload an unlocked copy.',
  pdf_too_many_pages: 'Please upload only the pages of your ID (at most 5).',
};
const msg = (e) => FRIENDLY[e?.message] || errorText(e);

/** KYC in two steps: PAN number, then an ID proof PDF checked by the AI (unclear cases go to a claims agent). */
export default function KycCard({ profile, onChange }) {
  const [pan, setPan] = useState('');
  const [docType, setDocType] = useState('pan_card');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const fileRef = useRef(null);
  const status = profile.kyc_status;

  async function savePan(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await api('/users/me/kyc', { method: 'POST', body: { pan } }); await onChange(); } catch (err) { setError(err); } finally { setBusy(false); }
  }

  async function upload(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null); setResult(null);
    if (file.type && file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) { setError(new Error('pdf_required')); return; }
    if (file.size > MAX_MB * 1024 * 1024) { setError(new Error('file_too_large')); return; }
    setBusy(true);
    try {
      const r = await api('/users/me/kyc/document', { method: 'POST', body: { doc_type: docType, filename: file.name, content_base64: await fileToBase64(file) } });
      setResult(r.kyc_result);
      await onChange();
    } catch (err) { setError(err); } finally { setBusy(false); }
  }

  return (
    <div className="card form">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ margin: 0 }}>KYC verification</h3><Badge status={status} />
      </div>
      <p className="muted small">KYC is required before you buy a policy or file a claim. Your PAN is stored securely and always shown masked.</p>

      {status === 'VERIFIED' && (
        <div className="alert info"><Icon name="check" size={18} />Your KYC is verified. PAN on file: <b>{profile.pan}</b></div>
      )}

      {!profile.pan && status !== 'VERIFIED' && (
        <form onSubmit={savePan} style={{ display: 'grid', gap: '.6rem' }}>
          <b className="small">Step 1 of 2: your PAN</b>
          <label className="field">PAN number<input value={pan} onChange={(e) => setPan(e.target.value.toUpperCase())} placeholder="ABCDE1234F" maxLength={10} /></label>
          <small className="muted">Save your full name and date of birth first. They must match your ID.</small>
          <button type="submit" className="btn primary" disabled={busy || pan.length !== 10}>Continue</button>
        </form>
      )}

      {profile.pan && ['DOCUMENT_REQUIRED', 'IN_REVIEW', 'PENDING'].includes(status) && (
        <div style={{ display: 'grid', gap: '.6rem' }}>
          <div className="small">PAN on file: <b>{profile.pan}</b></div>
          {status === 'IN_REVIEW'
            ? <div className="alert info"><Icon name="clock" size={18} />Your ID proof is with our team for a quick manual check. You'll get a notification once it's done. You can also upload a clearer document.</div>
            : <b className="small">Step 2 of 2: upload your ID proof (PDF)</b>}
          {profile.kyc_note && status !== 'IN_REVIEW' && <div className="alert"><Icon name="alert" size={18} />{profile.kyc_note}</div>}
          <label className="field">Document<select value={docType} onChange={(e) => setDocType(e.target.value)}>
            <option value="pan_card">PAN card (e-PAN PDF)</option><option value="aadhaar">Aadhaar (downloaded PDF)</option>
          </select></label>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden onChange={upload} aria-label="Upload ID proof" />
          <button type="button" className="btn primary" disabled={busy} onClick={() => fileRef.current?.click()}>
            <Icon name="doc" size={17} />{busy ? 'Checking your document…' : 'Choose PDF'}
          </button>
          <small className="muted">The name and date of birth on the document must match your profile. Numbers like Aadhaar are hidden before any automated check.</small>
        </div>
      )}

      {result && (
        <div className={`ca-result ${result.status === 'VERIFIED' ? 'ok' : result.status === 'IN_REVIEW' ? 'warn' : 'bad'}`}>
          <b>{result.status === 'VERIFIED' ? 'Verified' : result.status === 'IN_REVIEW' ? 'Sent for a manual check' : 'Please upload a different document'}</b>
          {result.summary && <p>{result.summary}</p>}
          {result.issues?.length > 0 && <ul>{result.issues.map((i) => <li key={i}>{i}</li>)}</ul>}
        </div>
      )}
      {error && <div className="alert"><Icon name="alert" size={18} />{msg(error)}</div>}
    </div>
  );
}
