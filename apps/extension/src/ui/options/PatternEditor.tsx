import { useMemo, useState } from 'react';
import { explainPattern, type LockedFailure } from '@locked/core';
import { Button, Field, TextInput } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';

/**
 * Add a site with a live explanation (D19): what the pattern means in plain words, what it matches and what it does not,
 * including the lexical expansion of `label.*`. A protected ancestor such as google.com offers the exact hosts (D20).
 */
export function PatternEditor({ setId, onAdded }: { setId: string; onAdded: () => void }) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const trimmed = input.trim();
  const ex = useMemo(() => (trimmed === '' ? null : explainPattern(trimmed)), [trimmed]);

  const add = async (pattern: string, exactHost?: boolean): Promise<void> => {
    setBusy(true);
    setServerError(null);
    const r = await sendCommand({ t: 'rule.add', v: 1, setId, input: pattern, ...(exactHost === undefined ? {} : { exactHost }) });
    setBusy(false);
    if (r.ok) {
      setInput('');
      onAdded();
    } else setServerError(r.error.message);
  };

  const error: LockedFailure | null = ex && !ex.ok ? ex.error : null;
  return (
    <form
      className="opt-stack"
      data-testid="pattern-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (ex?.ok) void add(trimmed);
      }}
    >
      <Field label="Add a site" hint="A domain like example.com, a path like example.com/feed, or a wildcard like example.*" error={serverError ?? (error && error.code !== 'PROTECTED_HOST' ? error.reason : null)}>
        {({ id, describedBy, invalid }) => <TextInput id={id} describedBy={describedBy} invalid={invalid} value={input} onChange={(e) => setInput(e.target.value)} autoComplete="off" spellCheck={false} placeholder="example.com" />}
      </Field>

      {error?.code === 'PROTECTED_HOST' && (
        <div className="opt-note" data-testid="protected-note" role="status">
          <p>{error.reason}</p>
          {error.suggestions && error.suggestions.length > 0 && (
            <>
              <p className="lk-secondary">Block a specific site instead:</p>
              <div className="lk-chips">
                {error.suggestions.map((s) => (
                  <Button key={`${s.pattern}:${s.exactHost}`} variant="secondary" disabled={busy} onClick={() => void add(s.pattern, s.exactHost)} data-testid="suggestion">
                    {s.pattern}
                  </Button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {ex?.ok && (
        <div className="opt-note" data-testid="explain" role="status" aria-live="polite">
          <p>
            Blocks <span className="lk-mono" data-testid="explain-display">{ex.display}</span>
          </p>
          {ex.hints.length > 0 && (
            <ul className="opt-bullets" data-testid="explain-hints">
              {ex.hints.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          )}
          <div className="opt-two opt-two--tight">
            <div>
              <p className="lk-label lk-secondary">Matches</p>
              <ul className="opt-bullets lk-mono" data-testid="explain-matches">
                {ex.matches.slice(0, 4).map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="lk-label lk-secondary">Does not match</p>
              <ul className="opt-bullets lk-mono" data-testid="explain-nonmatches">
                {ex.nonMatches.slice(0, 4).map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
      <div>
        <Button variant="primary" type="submit" disabled={busy || !ex?.ok} data-testid="add-site">
          {busy ? 'Adding…' : 'Add site'}
        </Button>
      </div>
    </form>
  );
}
