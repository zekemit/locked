import { useState } from 'react';
import { PRESETS } from '@locked/core';
import { Button } from '@locked/ui';
import { proposePreset } from '../bridge/client.ts';
import { useExtension } from '../bridge/useExtension.tsx';

type Status = { kind: 'idle' } | { kind: 'sending' } | { kind: 'waiting' } | { kind: 'error'; message: string };

/**
 * Rows, not cards. "Add in extension" only *proposes* a preset: the extension opens its own confirmation and creates nothing until
 * the person confirms there, so this page never says it worked (D10).
 */
export function PresetRows({ detail }: { detail: boolean }) {
  const { detection } = useExtension();
  const [status, setStatus] = useState<Record<string, Status>>({});
  const ready = detection.state === 'installed';
  const add = async (id: string): Promise<void> => {
    setStatus((s) => ({ ...s, [id]: { kind: 'sending' } }));
    const r = await proposePreset(id);
    setStatus((s) => ({ ...s, [id]: r.kind === 'ok' ? { kind: 'waiting' } : { kind: 'error', message: r.kind === 'error' ? r.message : 'Locked did not answer. Check that it is installed and enabled.' } }));
  };
  return (
    <ul className="hub-rows" data-testid="preset-rows">
      {PRESETS.map((p) => {
        const st = status[p.id] ?? { kind: 'idle' };
        return (
          <li key={p.id} className="hub-row" data-preset={p.id}>
            <div className="hub-row__main">
              <h3 className="hub-row__name">{p.name}</h3>
              <p className="lk-secondary hub-row__meta"><span className="lk-mono" data-metric>{p.patterns.length}</span> sites · {p.mode === 'always' ? 'always on' : 'working hours'}</p>
              {detail && <p className="lk-secondary hub-row__desc">{p.description}</p>}
              {detail && (
                <details className="hub-disclosure">
                  <summary>Show the {p.patterns.length} sites</summary>
                  <ul className="hub-sites lk-mono">{p.patterns.map((s) => <li key={s}>{s}</li>)}</ul>
                </details>
              )}
            </div>
            <div className="hub-row__act">
              <Button variant="secondary" disabled={!ready || st.kind === 'sending'} onClick={() => void add(p.id)} data-testid={`add-${p.id}`} aria-describedby={`status-${p.id}`}>
                Add in extension
              </Button>
              <p id={`status-${p.id}`} className="lk-secondary hub-row__status" role="status" data-testid={`status-${p.id}`}>
                {st.kind === 'waiting' && 'Waiting for confirmation in the extension.'}
                {st.kind === 'error' && st.message}
                {st.kind === 'idle' && !ready && detection.state !== 'checking' && 'Install Locked to add presets.'}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
