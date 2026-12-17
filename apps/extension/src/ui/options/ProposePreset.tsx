import { useState } from 'react';
import { getPreset } from '@locked/core';
import { Banner, Button } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';

/**
 * The hub can only *propose* a bundled preset (D10). Nothing exists until the person presses Confirm here, inside the extension,
 * where the sites, schedule and friction are shown in full before anything is created.
 */
export function ProposePreset({ presetId }: { presetId: string | null }) {
  const preset = presetId ? getPreset(presetId) : undefined;
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'cancelled'>('idle');
  const [error, setError] = useState<string | null>(null);

  if (!preset) {
    return (
      <section className="opt-card opt-stack" data-testid="propose" data-state="unknown">
        <h1 className="opt-h1">That preset isn’t available.</h1>
        <p className="lk-secondary">This version of Locked doesn’t include it. Choose a preset from the welcome page, or build a block set yourself.</p>
        <a className="lk-btn lk-btn--secondary" href="#/welcome">See presets</a>
      </section>
    );
  }
  if (state === 'done' || state === 'cancelled') {
    return (
      <section className="opt-card opt-stack" data-testid="propose" data-state={state}>
        <h1 className="opt-h1">{state === 'done' ? `${preset.name} is on.` : 'Nothing was added.'}</h1>
        <p className="lk-secondary">{state === 'done' ? 'You can review or change it under Block sets.' : 'The preset was not applied. Your rules are unchanged.'}</p>
        <a className="lk-btn lk-btn--secondary" href="#/sets">Open block sets</a>
      </section>
    );
  }
  const confirm = async (): Promise<void> => {
    setState('busy');
    setError(null);
    const r = await sendCommand({ t: 'preset.apply', v: 1, presetId: preset.id });
    if (r.ok) setState('done');
    else {
      setState('idle');
      setError(r.error.message);
    }
  };
  return (
    <section className="opt-card opt-stack" data-testid="propose" data-state="confirm" aria-labelledby="propose-title">
      <p className="lk-label">Proposed by locked.innocloud.net</p>
      <h1 className="opt-h1" id="propose-title">Add the {preset.name} preset?</h1>
      <p className="lk-secondary">{preset.description}</p>
      <dl className="opt-facts">
        <div><dt>When</dt><dd>{preset.mode === 'always' ? 'Always' : 'During working hours, Monday to Friday'}</dd></div>
        <div><dt>Wait before an override</dt><dd className="lk-mono">{preset.coolingOffSec} s</dd></div>
        <div><dt>Longest override</dt><dd className="lk-mono">{preset.maxOverrideDurationMin} min</dd></div>
      </dl>
      <p className="lk-label">{preset.patterns.length} sites</p>
      <ul className="opt-chips" data-testid="propose-sites">
        {preset.patterns.map((p) => (
          <li key={p} className="lk-mono">{p}</li>
        ))}
      </ul>
      {error && <Banner tone="warn" title="Couldn’t add the preset"><span role="alert">{error}</span></Banner>}
      <div className="opt-row">
        <Button variant="primary" disabled={state === 'busy'} onClick={() => void confirm()} data-testid="propose-confirm">{state === 'busy' ? 'Adding…' : 'Confirm'}</Button>
        <Button variant="secondary" disabled={state === 'busy'} onClick={() => setState('cancelled')} data-testid="propose-cancel">Cancel</Button>
      </div>
    </section>
  );
}
