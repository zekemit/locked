import { useState } from 'react';
import type { Prefs } from '@locked/core';
import { Banner, Button, Field, Pill, SegmentedControl, Switch, TextInput } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';
import type { PageData, Snapshot } from '../data.ts';
import { fmtWhen } from '../format.ts';
import { FrictionBanner, useFriction } from './friction.tsx';
import { IncognitoNotice } from './IncognitoNotice.tsx';

const SYNC_LIMIT_BYTES = 90 * 1024;

export function SyncStatusView({ sync }: { sync: PageData['sync'] }) {
  if (!sync || sync.state === 'off') {
    return <p className="lk-secondary" data-testid="sync-status" data-state="off">Backup is off. Your settings stay on this device.</p>;
  }
  if (sync.state === 'paused') {
    return (
      <div data-testid="sync-status" data-state="paused">
        <Banner tone="warn" title="Sync is paused">
          {sync.reason === 'write_failed'
            ? 'Chrome refused the last sync write. Locked keeps working from this device and will try again when something changes.'
            : 'Your sites and sets are bigger than Chrome’s sync limit. Locked keeps enforcing everything from this device and nothing is lost. Remove sites you no longer need to resume syncing.'}
          {sync.bytes !== undefined && <span className="lk-mono"> ({Math.round(sync.bytes / 1024)} KB of {SYNC_LIMIT_BYTES / 1024} KB)</span>}
        </Banner>
      </div>
    );
  }
  return (
    <p className="lk-secondary" data-testid="sync-status" data-state="ok">
      Backed up to your Chrome profile (one way: this device to Chrome sync){sync.items !== undefined ? `, ${sync.items} items` : ''}{sync.bytes !== undefined ? `, ${Math.round(sync.bytes / 1024)} KB` : ''}{sync.lastWriteAt ? `, last at ${fmtWhen(sync.lastWriteAt)}` : ''}.
    </p>
  );
}

export function Settings({ data, snap, onChanged }: { data: PageData; snap: Snapshot | null; onChanged: () => void }) {
  const prefs = snap?.prefs;
  const friction = useFriction(onChanged);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [cost, setCost] = useState<string | null>(null);
  const [idle, setIdle] = useState<string | null>(null);

  const setPref = async (p: Partial<Prefs>): Promise<void> => {
    const r = await sendCommand({ t: 'prefs.set', v: 1, prefs: p });
    setNotice(r.ok ? null : r.error.message);
    onChanged();
  };

  if (!prefs) return <p className="lk-secondary">Loading…</p>;
  return (
    <div className="opt-page" data-testid="settings">
      <header className="opt-page__head"><h1 className="lk-h1">Settings</h1></header>
      {notice && <p className="lk-field__error" role="alert">{notice}</p>}

      <section className="opt-card opt-stack">
        <h2 className="lk-label">Appearance</h2>
        <SegmentedControl label="Theme" value={prefs.theme} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} onChange={(theme) => void setPref({ theme })} />
      </section>

      <section className="opt-card opt-stack">
        <h2 className="lk-label">Estimates</h2>
        <Field label="Minutes one distraction usually costs" hint="Used for “time saved”. It is an estimate, not a measurement.">
          {({ id, describedBy, invalid }) => (
            <TextInput id={id} describedBy={describedBy} invalid={invalid} type="number" min={0} max={60} value={cost ?? String(Math.round(prefs.distractionCostSec / 60))} onChange={(e) => setCost(e.target.value)} onBlur={() => cost !== null && void setPref({ distractionCostSec: Math.max(0, Math.min(60, Math.round(Number(cost) || 0))) * 60 }).then(() => setCost(null))} />
          )}
        </Field>
        <Field label="Seconds before time limits pause when you are away" hint="Between 15 and 600.">
          {({ id, describedBy, invalid }) => (
            <TextInput id={id} describedBy={describedBy} invalid={invalid} type="number" min={15} max={600} value={idle ?? String(prefs.idleSeconds)} onChange={(e) => setIdle(e.target.value)} onBlur={() => idle !== null && void setPref({ idleSeconds: Math.max(15, Math.min(600, Math.round(Number(idle) || 60))) }).then(() => setIdle(null))} />
          )}
        </Field>
      </section>

      <section className="opt-card opt-stack">
        <h2 className="lk-label">Privacy</h2>
        <div className="opt-row">
          <div>
            <p>Let locked.innocloud.net show my top five sites</p>
            <p className="lk-secondary">Off by default. Only when you ask on the hub, and only a short summary. Your rules and journal never leave this browser.</p>
          </div>
          <Switch label="Share top sites with the hub" checked={prefs.shareTopDomains} onChange={(shareTopDomains) => void setPref({ shareTopDomains })} />
        </div>
      </section>

      <section className="opt-card opt-stack">
        <h2 className="lk-label">Incognito</h2>
        <IncognitoNotice where="settings" />
      </section>

      <section className="opt-card opt-stack">
        <h2 className="lk-label">Sync</h2>
        <p className="lk-secondary" data-testid="sync-copy">
          A one-way backup. Locked copies your sites and block sets to Chrome sync, and does not restore them on another device in this version. To move your setup, export it below.
        </p>
        <SyncStatusView sync={data.sync} />
      </section>

      <section className="opt-card opt-stack">
        <h2 className="lk-label">Your data</h2>
        {friction.pending && <FrictionBanner pending={friction.pending} busy={friction.busy} onConfirm={() => void friction.run(friction.pending!.cmd)} onCancel={friction.cancel} />}
        {friction.error && <p className="lk-field__error" role="alert">{friction.error}</p>}
        <div className="opt-row">
          {confirmWipe ? (
            <>
              <span>Delete every set, rule, journal entry and statistic on this device? This cannot be undone.</span>
              <Button variant="primary" onClick={() => void friction.run({ t: 'data.wipe', v: 1, confirm: true }).then(() => setConfirmWipe(false))} disabled={friction.busy} data-testid="wipe-confirm">Delete everything</Button>
              <Button variant="text" onClick={() => setConfirmWipe(false)}>Cancel</Button>
            </>
          ) : (
            <Button variant="secondary" onClick={() => setConfirmWipe(true)} data-testid="wipe">Delete all data…</Button>
          )}
        </div>
      </section>

      <p className="lk-secondary lk-mono" data-testid="version">Locked {chrome.runtime.getManifest().version}</p>
      {snap?.degraded && <Pill tone="locked">Reduced mode: {snap.degraded.reason}</Pill>}
    </div>
  );
}
