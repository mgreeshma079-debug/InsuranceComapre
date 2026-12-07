import { useEffect, useRef, useState } from 'react';

/** Animates a number from 0 to `value` when it scrolls into view. */
export function CountUp({ value, decimals = 0, prefix = '', suffix = '', duration = 1200 }) {
  const [shown, setShown] = useState(0);
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !Number.isFinite(value)) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { setShown(value); return undefined; }
    let raf;
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      const start = performance.now();
      const tick = (t) => {
        const p = Math.min(1, (t - start) / duration);
        setShown(value * (1 - (1 - p) ** 3));
        if (p < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [value, duration]);
  return <span ref={ref}>{prefix}{shown.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}{suffix}</span>;
}

export function Skeleton({ h = 120, count = 1 }) {
  return Array.from({ length: count }, (_, i) => <div key={i} className="skeleton" style={{ height: h }} />);
}

export function Empty({ icon, title, children }) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      <p className="muted">{children}</p>
    </div>
  );
}

const LABELS = {
  PENDING_PAYMENT: 'Pending payment', ACTIVE: 'Active', CANCELLED: 'Cancelled', EXPIRED: 'Expired',
  SUBMITTED: 'Submitted', FLAGGED: 'Under review', APPROVED: 'Approved', REJECTED: 'Rejected', SETTLED: 'Settled',
  CAPTURED: 'Paid', FAILED: 'Failed', PROCESSING: 'Processing', REFUND_PENDING: 'Refund pending', VERIFIED: 'Verified', PENDING: 'Not started',
  DOCUMENT_REQUIRED: 'ID proof needed', IN_REVIEW: 'Under review',
};
export function Badge({ status, staff = false }) {
  const label = status === 'FLAGGED' && staff ? 'Flagged' : LABELS[status] || status;
  return <span className={`badge b-${status}`}>{label}</span>;
}
