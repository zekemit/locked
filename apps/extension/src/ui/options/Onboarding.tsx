import { useState } from 'react';
import { PRESETS } from '@locked/core';
import { Button } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';
import { IncognitoNotice } from './IncognitoNotice.tsx';

const PERMISSIONS: ReadonlyArray<{ name: string; plain: string }> = [
  { name: 'Block sites', plain: 'Lets Locked send a blocked address to its own calm page instead of loading it. Locked never reads what is on a page.' },
  { name: 'Access to all sites', plain: 'Needed so a rule can match any address you choose. Addresses are matched on this device and are never sent anywhere.' },
  { name: 'Storage', plain: 'Keeps your sets, rules and journal in this browser. A short copy of your settings may sync through your Chrome profile.' },
  { name: 'Alarms', plain: 'Wakes Locked at the start and end of a schedule or timer, even after a restart.' },
  { name: 'Page navigation', plain: 'Notices when a single-page site changes its address without reloading, so a blocked page cannot slip in that way.' },
  { name: 'Idle detection', plain: 'Pauses a daily limit while you are away from the computer.' },
];

export function Onboarding({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<string | null>(null);

  const apply = async (id: string): Promise<void> => {
    setBusy(id);
    setError(null);
    const r = await sendCommand({ t: 'preset.apply', v: 1, presetId: id });
    setBusy(null);
    if (r.ok) setApplied(id);
    else setError(r.error.message);
  };
  const finish = async (to: string): Promise<void> => {
    await sendCommand({ t: 'prefs.set', v: 1, prefs: { onboardingDone: true } });
    onDone();
    location.hash = to;
  };

  return (
    <div className="opt-page opt-welcome" data-testid="onboarding">
      <header className="opt-page__head">
        <h1 className="lk-h1">Welcome to Locked</h1>
      </header>
      <p className="lk-secondary opt-lede">A calm blocker that keeps working when you would rather it did not. Everything stays on this device. Here is what it needs, in plain words.</p>

      <section className="opt-card opt-stack" aria-labelledby="perm-h">
        <h2 className="lk-label" id="perm-h">What Locked asks Chrome for</h2>
        <dl className="opt-perms" data-testid="permissions">
          {PERMISSIONS.map((p) => (
            <div key={p.name}>
              <dt>{p.name}</dt>
              <dd className="lk-secondary">{p.plain}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="opt-card opt-stack" aria-labelledby="inc-h">
        <h2 className="lk-label" id="inc-h">Incognito (optional)</h2>
        <IncognitoNotice where="onboarding" />
      </section>

      <section className="opt-card opt-stack" aria-labelledby="start-h">
        <h2 className="lk-label" id="start-h">Start from a set</h2>
        <ul className="opt-presets">
          {PRESETS.map((p) => (
            <li key={p.id} className="opt-preset">
              <div>
                <p>{p.name}</p>
                <p className="lk-secondary">{p.description}</p>
              </div>
              <Button variant="secondary" disabled={busy !== null || applied === p.id} onClick={() => void apply(p.id)} data-testid={`preset-${p.id}`}>
                {applied === p.id ? 'Added' : busy === p.id ? 'Adding…' : 'Add'}
              </Button>
            </li>
          ))}
        </ul>
        {error && <p className="lk-field__error" role="alert">{error}</p>}
      </section>

      <div className="opt-row">
        <Button variant="primary" large onClick={() => void finish('#/overview')} data-testid="finish">{applied ? 'Finish setup' : 'Skip for now'}</Button>
        <Button variant="text" onClick={() => void finish('#/sets/new')}>Build my own set</Button>
      </div>
    </div>
  );
}
