import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { errorText } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon from '../components/Icon.jsx';

// Only allow same-site relative redirects (open-redirect protection).
const safeNext = (n) => (n && n.startsWith('/') && !n.startsWith('//') ? n : '/');

function strength(pw) {
  let s = 0;
  if (pw.length >= 8) s++;
  if (/[A-Za-z]/.test(pw) && /\d/.test(pw)) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 12) s++;
  return s;
}
const STRENGTH = ['', 'Weak', 'Fair', 'Good', 'Strong'];
const STRENGTH_COLOR = ['var(--line)', 'var(--bad)', 'var(--warn)', '#3b82f6', 'var(--ok)'];

export default function Login() {
  const { login, register } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', full_name: '', phone: '' });
  const [show, setShow] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const field = (k) => ({ id: `auth-${k}`, value: form[k], onChange: (e) => setForm((f) => ({ ...f, [k]: e.target.value })) });
  const s = strength(form.password);
  const next = params.get('next');
  const submitLabel = mode === 'login' ? 'Sign in' : 'Create account';

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await login(form.email, form.password);
      else await register({ email: form.email, password: form.password, full_name: form.full_name, ...(form.phone ? { phone: form.phone } : {}) });
      navigate(safeNext(next), { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="container page">
      <div className="auth">
        <div className="auth-side">
          <span className="brand" style={{ color: '#fff' }}><span className="brand-mark"><Icon name="shield" size={18} /></span><span className="brand-text">Insure<span>Compare</span></span></span>
          <h2>{mode === 'login' ? 'Welcome back' : 'Get covered in minutes'}</h2>
          <ul>
            <li><Icon name="check" size={18} /><span><b style={{ color: '#fff' }}>All your policies in one place</b><br />Download details, renew and track status.</span></li>
            <li><Icon name="check" size={18} /><span><b style={{ color: '#fff' }}>File & track claims online</b><br />From submission to settlement, step by step.</span></li>
            <li><Icon name="check" size={18} /><span><b style={{ color: '#fff' }}>Secure by design</b><br />Encrypted sessions; card numbers are never stored.</span></li>
          </ul>
          {next?.startsWith('/checkout') && <div className="eyebrow-pill" style={{ alignSelf: 'flex-start' }}><Icon name="lock" size={14} />Your selected quote is saved</div>}
        </div>

        <div className="auth-main">
          <div className="tabs2" role="tablist">
            <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => { setMode('login'); setError(null); }}>Sign in</button>
            <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''} onClick={() => { setMode('register'); setError(null); }}>Create account</button>
          </div>
          <form className="form" onSubmit={submit}>
            {mode === 'register' && <label className="field" htmlFor="auth-full_name">Full name<input {...field('full_name')} required minLength={2} placeholder="Ravi Kumar" /></label>}
            <label className="field" htmlFor="auth-email">Email<input type="email" autoComplete="username" {...field('email')} required placeholder="you@example.com" /></label>
            <label className="field" htmlFor="auth-password">Password
              <span className="input-wrap">
                <input type={show ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} {...field('password')} required minLength={8} />
                <button type="button" className="btn ghost" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}><Icon name="eye" size={18} /></button>
              </span>
            </label>
            {mode === 'register' && form.password && (
              <div>
                <div className="pw-meter">{[1, 2, 3, 4].map((i) => <i key={i} style={{ background: i <= s ? STRENGTH_COLOR[s] : undefined }} />)}</div>
                <small className="muted">{STRENGTH[s]} · use 8+ characters with letters and digits</small>
              </div>
            )}
            {mode === 'register' && <label className="field" htmlFor="auth-phone">Mobile <small>(optional)</small><input {...field('phone')} pattern="\+?[0-9]{10,13}" placeholder="9876543210" /></label>}
            {error && <div className="alert"><Icon name="alert" size={18} />{errorText(error)}</div>}
            <button type="submit" className="btn primary lg block" disabled={busy}>{busy ? 'Please wait…' : submitLabel}</button>
            <p className="small muted center" style={{ margin: 0 }}>By continuing you agree to our terms. We never sell your data.</p>
          </form>
        </div>
      </div>
    </div>
  );
}
