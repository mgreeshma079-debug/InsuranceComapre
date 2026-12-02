import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import Icon from './components/Icon.jsx';
import Home from './pages/Home.jsx';
import Quote from './pages/Quote.jsx';
import Login from './pages/Login.jsx';
import Checkout from './pages/Checkout.jsx';
import Account from './pages/Account.jsx';
import Staff from './pages/Staff.jsx';

function RequireAuth({ children, roles }) {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <div className="container page"><div className="skeleton" style={{ height: 220 }} /></div>;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (roles && !roles.includes(user.role)) {
    return <div className="container page"><div className="alert"><Icon name="lock" />You do not have access to this page.</div></div>;
  }
  return children;
}

function Header() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { setOpen(false); }, [pathname]);
  const staff = user && ['agent', 'admin'].includes(user.role);
  const initials = user?.full_name?.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <header className="topbar">
      <div className="container">
        <Link to="/" className="brand" aria-label="InsureCompare home">
          <span className="brand-mark"><Icon name="shield" size={18} /></span>
          <span className="brand-text">Insure<span>Compare</span></span>
        </Link>
        <button className="menu-toggle" onClick={() => setOpen(!open)} aria-label="Menu" aria-expanded={open}>
          <Icon name={open ? 'close' : 'menu'} size={24} />
        </button>
        <nav className={`nav ${open ? 'open' : ''}`}>
          <NavLink to="/quote/health"><Icon name="health" size={17} />Health</NavLink>
          <NavLink to="/quote/life"><Icon name="life" size={17} />Term Life</NavLink>
          <NavLink to="/quote/motor"><Icon name="motor" size={17} />Motor</NavLink>
          <NavLink to="/quote/travel"><Icon name="travel" size={17} />Travel</NavLink>
          {user && !staff && <NavLink to="/account"><Icon name="user" size={17} />My account</NavLink>}
          {staff && <NavLink to="/staff"><Icon name="claim" size={17} />Claims desk</NavLink>}
          {user ? (
            <span className="user-chip">
              <span className="avatar">{initials}</span>
              <span className="small"><b>{user.full_name.split(' ')[0]}</b></span>
              <button className="btn ghost" onClick={logout} title="Log out" aria-label="Log out"><Icon name="logout" size={18} /></button>
            </span>
          ) : (
            <Link to="/login" className="cta">Sign in</Link>
          )}
        </nav>
      </div>
    </header>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <div className="container">
        <div className="cols">
          <div>
            <Link to="/" className="brand"><span className="brand-mark"><Icon name="shield" size={18} /></span><span className="brand-text">Insure<span>Compare</span></span></Link>
            <p className="small" style={{ marginTop: '1rem', maxWidth: 320 }}>Compare insurance from leading insurers side by side, with transparent claim settlement ratios, and buy online in minutes.</p>
          </div>
          <div>
            <h4>Insurance</h4>
            <Link to="/quote/health">Health insurance</Link>
            <Link to="/quote/life">Term life insurance</Link>
            <Link to="/quote/motor">Car & bike insurance</Link>
            <Link to="/quote/travel">Travel insurance</Link>
          </div>
          <div>
            <h4>Your account</h4>
            <Link to="/account">My policies</Link>
            <Link to="/account">File a claim</Link>
            <Link to="/account">Payments</Link>
            <Link to="/login">Sign in / Register</Link>
          </div>
          <div>
            <h4>Support</h4>
            <span className="small">Claims helpline<br /><b style={{ color: '#fff' }}>1800-555-0199</b> (toll free)</span>
            <span className="small" style={{ display: 'block', marginTop: '.6rem' }}>support@insurecompare.example</span>
          </div>
        </div>
        <div className="legal">
          <span>© {new Date().getFullYear()} InsureCompare · Demo application, insurers and plans are fictional.</span>
          <span>Secured with RS256 JWT · Card data never stored</span>
        </div>
      </div>
    </footer>
  );
}

export default function App() {
  const { pathname } = useLocation();
  // Block body on purpose: newer Chromium returns a Promise from scrollTo, which React would treat as a cleanup.
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return (
    <>
      <Header />
      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/quote/:category" element={<Quote />} />
          <Route path="/login" element={<Login />} />
          <Route path="/checkout/:quoteId" element={<RequireAuth roles={['customer']}><Checkout /></RequireAuth>} />
          <Route path="/account" element={<RequireAuth><Account /></RequireAuth>} />
          <Route path="/staff" element={<RequireAuth roles={['agent', 'admin']}><Staff /></RequireAuth>} />
          <Route path="*" element={<div className="container page center"><h2>Page not found</h2><Link to="/" className="btn blue">Back to home</Link></div>} />
        </Routes>
      </main>
      <Footer />
    </>
  );
}
