import { useCallback, useEffect, useState } from 'react';
import { Banner } from '@locked/ui';
import { usePageData, useSnapshot } from '../data.ts';
import { useTheme } from '../theme.ts';
import { BlockSets } from './BlockSets.tsx';
import { Journal } from './Journal.tsx';
import { Onboarding } from './Onboarding.tsx';
import { Overview } from './Overview.tsx';
import { ProposePreset } from './ProposePreset.tsx';
import { Settings } from './Settings.tsx';

const NAV = [
  { to: 'overview', label: 'Overview' },
  { to: 'sets', label: 'Block sets' },
  { to: 'journal', label: 'Journal' },
  { to: 'settings', label: 'Settings' },
] as const;

export function parseRoute(hash: string): { page: 'overview' | 'sets' | 'journal' | 'settings' | 'welcome' | 'propose'; param: string | null } {
  const [, page, param] = /^#\/([a-z]+)(?:\/([A-Za-z0-9_-]+))?/.exec(hash) ?? [];
  if (page === 'propose' ||page === 'sets' || page === 'journal' || page === 'settings' || page === 'welcome' || page === 'overview') return { page, param: param ?? null };
  return { page: 'overview', param: null };
}

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = (): void => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function Options() {
  const hash = useHash();
  const { snap, error, reload } = useSnapshot(undefined);
  const { data, loaded } = usePageData();
  useTheme(snap?.prefs.theme);
  const route = parseRoute(hash);
  const firstRun = snap !== null && loaded && data.sets.length === 0 && !snap.prefs.onboardingDone;
  // Welcome stays until the person finishes: applying a preset adds a set, which must not pull the page out from under them.
  const [welcoming, setWelcoming] = useState(false);
  useEffect(() => {
    if (firstRun) setWelcoming(true);
  }, [firstRun]);
  const page = hash === '' && (firstRun || welcoming) ? 'welcome' : route.page;
  const done = useCallback(() => {
    setWelcoming(false);
    reload();
  }, [reload]);

  useEffect(() => {
    document.title = page === 'welcome' ? 'Welcome to Locked' : page === 'propose' ? 'Add a preset · Locked' : `${NAV.find((n) => n.to === page)?.label ?? 'Locked'} · Locked`;
  }, [page]);

  return (
    <div className="opt" data-testid="options" data-page={page}>
      <a className="opt__skip lk-btn lk-btn--secondary" href="#main">Skip to content</a>
      <nav className="opt__nav" aria-label="Dashboard">
        <p className="opt__brand">Locked</p>
        <ul>
          {NAV.map((n) => (
            <li key={n.to}>
              <a href={`#/${n.to}`} className="opt__link" aria-current={page === n.to ? 'page' : undefined}>{n.label}</a>
            </li>
          ))}
        </ul>
      </nav>
      <main id="main" className="opt__main" tabIndex={-1}>
        {snap?.degraded && (
          <Banner tone="warn" title="Locked is running in a reduced mode">
            <span data-testid="options-degraded">Reason: {snap.degraded.reason}. Blocking still works through the backup path.</span>
          </Banner>
        )}
        {data.sync?.state === 'paused' && page !== 'settings' && (
          <Banner tone="warn" title="Sync is paused">
            <span data-testid="sync-paused-banner">Your sets are too big for Chrome sync. Everything still works on this device. <a href="#/settings">Details</a></span>
          </Banner>
        )}
        {error && <p className="lk-field__error" role="alert">{error}</p>}
        {page === 'welcome' && <Onboarding onDone={done} />}
        {page === 'propose' && <ProposePreset presetId={route.param} />}
        {page === 'overview' && <Overview data={data} snap={snap} />}
        {page === 'sets' && <BlockSets data={data} snap={snap} route={route.param} />}
        {page === 'journal' && <Journal logs={data.logs} />}
        {page === 'settings' && <Settings data={data} snap={snap} onChanged={done} />}
      </main>
    </div>
  );
}
