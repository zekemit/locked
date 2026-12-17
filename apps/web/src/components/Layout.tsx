import { type ReactNode } from 'react';
import { Link, usePath, resolve } from '../router.tsx';
import { STORE_URL } from './DetectionPanel.tsx';
import { useExtension } from '../bridge/useExtension.tsx';

const NAV = [
  { to: '/presets', label: 'Presets' },
  { to: '/insights', label: 'Insights' },
  { to: '/privacy', label: 'Privacy' },
] as const;

export function Layout({ children }: { children: ReactNode }) {
  const path = resolve(usePath());
  const { detection } = useExtension();
  return (
    <div className="hub">
      <a className="hub-skip lk-btn lk-btn--secondary" href="#main">Skip to content</a>
      <header className="hub-head">
        <Link to="/" className="hub-brand" aria-label="Locked, home">Locked</Link>
        <nav aria-label="Main" className="hub-nav">
          <ul>
            {NAV.map((n) => (
              <li key={n.to}>
                <Link to={n.to} className="hub-link" {...(path === n.to ? { 'aria-current': 'page' as const } : {})}>{n.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
        {detection.state === 'not_installed' && <a className="lk-btn lk-btn--primary hub-cta" href={STORE_URL} rel="noopener">Add to Chrome</a>}
      </header>
      <main id="main" className="hub-main" tabIndex={-1}>{children}</main>
      <footer className="hub-foot">
        <p className="lk-secondary">Locked has no server and no account. Your rules and history stay in your browser.</p>
        <p className="lk-secondary"><Link to="/privacy">Privacy</Link> · <a href="https://github.com/zekemit/locked" rel="noopener">Source</a></p>
      </footer>
    </div>
  );
}
