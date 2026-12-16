import { useCallback, useState } from 'react';
import type { Command, Response, ResponseError } from '@locked/core';
import { Banner, Button, useNow } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';

interface Pending {
  cmd: Command;
  endsAt: number;
  message: string;
}

/**
 * D25 end to end. A weakening edit comes back as FRICTION_REQUIRED with the end of the persisted wait.
 * The page shows the countdown, then repeats the very same command; the service worker applies it once the wait is over.
 */
export function useFriction(onApplied: () => void) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async <T,>(cmd: Command): Promise<Response<T>> => {
      setBusy(true);
      setError(null);
      const r = await sendCommand<T>(cmd);
      setBusy(false);
      if (r.ok) {
        setPending(null);
        onApplied();
      } else if (r.error.code === 'FRICTION_REQUIRED' && r.error.coolingEndsAt !== undefined) {
        setPending({ cmd, endsAt: r.error.coolingEndsAt, message: r.error.message });
      } else {
        setPending(null);
        setError(r.error.message);
      }
      return r;
    },
    [onApplied],
  );
  return { run, pending, cancel: () => setPending(null), error, busy, clearError: () => setError(null) };
}

export function FrictionBanner({ pending, busy, onConfirm, onCancel }: { pending: Pending; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const now = useNow(0, 250);
  const left = Math.max(0, Math.ceil((pending.endsAt - now) / 1000));
  return (
    <div data-testid="friction" data-left={left}>
      <Banner
        tone="warn"
        title="This change weakens a block, so Locked makes you wait."
        actions={
          <>
            <Button variant="primary" disabled={left > 0 || busy} onClick={onConfirm} data-testid="friction-confirm">
              {left > 0 ? `Confirm in ${left}s` : 'Confirm change'}
            </Button>
            <Button variant="text" onClick={onCancel} data-testid="friction-cancel">Keep the block</Button>
          </>
        }
      >
        <span role="timer" aria-live="off" className="lk-mono" data-testid="friction-timer">{left}s</span> left. It is logged in your journal once applied.
      </Banner>
    </div>
  );
}

export type { ResponseError };
