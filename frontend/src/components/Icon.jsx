// Small inline SVG icon set (no icon library dependency). Stroke icons on a 24px grid.
const P = {
  health: 'M12 21s-7-4.4-9.3-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.3 6c-2.3 4.6-9.3 9-9.3 9Z M9 12h2v-2h2v2h2v2h-2v2h-2v-2H9z',
  life: 'M12 3 4 6v6c0 4.4 3.4 8.3 8 9 4.6-.7 8-4.6 8-9V6l-8-3Z M9 12l2 2 4-4',
  motor: 'M5 16h14M3 13l2-5a2 2 0 0 1 1.9-1.3h10.2A2 2 0 0 1 19 8l2 5v4a1 1 0 0 1-1 1h-1M3 13v4a1 1 0 0 0 1 1h1M3 13h18 M7.5 18.5a1.5 1.5 0 1 0 0-.01 M16.5 18.5a1.5 1.5 0 1 0 0-.01',
  travel: 'M2 16l20-6-3-3-6 2-5-5-2 1 3 6-4 1-2-2-1 1 3 4z M3 21h18',
  shield: 'M12 3 4 6v6c0 4.4 3.4 8.3 8 9 4.6-.7 8-4.6 8-9V6l-8-3Z',
  check: 'M5 12l4 4L19 6',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  scale: 'M12 3v18 M5 21h14 M4 8h16 M7 8l-3 7a3 3 0 0 0 6 0z M17 8l-3 7a3 3 0 0 0 6 0z',
  lock: 'M6 11h12v10H6z M8 11V7a4 4 0 0 1 8 0v4',
  headset: 'M4 14v-2a8 8 0 0 1 16 0v2 M4 14h3v6H5a1 1 0 0 1-1-1z M20 14h-3v6h2a1 1 0 0 0 1-1z',
  doc: 'M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6',
  card: 'M3 6h18v12H3z M3 10h18 M7 15h4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4z M10 21h4',
  claim: 'M9 3h6l1 2h3v16H5V5h3z M9 12l2 2 4-4',
  logout: 'M15 4h4v16h-4 M10 8l-4 4 4 4 M6 12h10',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  menu: 'M4 7h16 M4 12h16 M4 17h16',
  close: 'M6 6l12 12 M18 6 6 18',
  rupee: 'M7 5h10 M7 9h10 M7 5c6 0 6 8 0 8h-1l7 7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2',
  alert: 'M12 3 2 20h20z M12 10v4 M12 17v.5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  sort: 'M7 4v16 M3 16l4 4 4-4 M17 20V4 M13 8l4-4 4 4',
  compare: 'M9 4H4v16h5 M15 4h5v16h-5 M12 2v20',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
};

export default function Icon({ name, size = 20, stroke = 2, className = '', fill = 'none' }) {
  return (
    <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor"
      strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name] || P.shield} />
    </svg>
  );
}

export const CATEGORY_META = {
  health: { icon: 'health', label: 'Health', color: '#e5484d', tint: '#fdecec', blurb: 'Cashless care at 10,000+ hospitals' },
  life: { icon: 'life', label: 'Term Life', color: '#1554f6', tint: '#e8efff', blurb: '₹1 Cr cover from ₹490/month' },
  motor: { icon: 'motor', label: 'Car & Bike', color: '#f08c00', tint: '#fff3e0', blurb: 'Renew in 2 minutes, zero paperwork' },
  travel: { icon: 'travel', label: 'Travel', color: '#0ca678', tint: '#e3f8f0', blurb: 'Medical + trip cover worldwide' },
};

/** Deterministic coloured initials badge for fictional insurers. */
export function InsurerLogo({ name, size = 44 }) {
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const initials = name.split(' ').map((w) => w[0]).slice(0, 2).join('');
  return (
    <span className="insurer-logo" style={{ width: size, height: size, background: `hsl(${hue} 70% 94%)`, color: `hsl(${hue} 60% 32%)` }}>
      {initials}
    </span>
  );
}

export function Stars({ value }) {
  return (
    <span className="stars" aria-label={`${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Icon key={i} name="star" size={14} stroke={1.5} fill={i <= Math.round(value) ? 'currentColor' : 'none'} />
      ))}
      <b>{value}</b>
    </span>
  );
}
