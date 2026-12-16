import { useEffect, useMemo, useState } from 'react';
import { Button, GateView, useNow, type OverrideValues, type SubmitOutcome } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';
import { originalFromHash } from '../../engine/gate.ts';
import { useSnapshot } from '../data.ts';
import { useTheme, usePrefersReducedMotion } from '../theme.ts';

interface GateOpen {
  match: null | { scope: string; pattern: string; matchType: string; domain: string; setIds: string[] };
  gateKey?: string;
  attemptNo?: number;
  now?: number;
  coolingOffSec?: number;
  coolingEndsAt?: number;
  requireReason?: boolean;
  minReasonLength?: number;
  maxDurationMin?: number;
  alreadyAllowed?: boolean;
}

interface Granted {
  kind: 'granted' | 'existing' | 'not_blocked';
  navigateTo: string;
}

const NEW_TAB = 'chrome://newtab/';

/** Return to Focus replaces nothing: it navigates this tab forward, so Back returns to the gate, never to a blank page (I-NAV-07). */
async function returnToFocus(): Promise<void> {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { url: NEW_TAB });
  else location.assign(NEW_TAB);
}

export function Gate() {
  const original = originalFromHash(location.hash);
  const { snap } = useSnapshot(undefined);
  useTheme(snap?.prefs.theme);
  const reduced = usePrefersReducedMotion();
  const [open, setOpen] = useState<GateOpen | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Measured once per response: the offset between the worker's clock and this page's clock.
  const skew = useMemo(() => (open?.now !== undefined ? open.now - Date.now() : 0), [open]);
  const now = useNow(skew, 1000);

  useEffect(() => {
    if (original === null) return;
    void sendCommand<GateOpen>({ t: 'gate.open', v: 1, originalUrl: original }).then((r) => (r.ok ? setOpen(r.data) : setFailure(r.error.message)));
  }, [original]);

  const domain = open?.match?.domain ?? (original ? safeHost(original) : '');
  useEffect(() => {
    document.title = domain ? `Blocked: ${domain}` : 'Locked';
  }, [domain]);

  if (original === null) return <Quiet title="This page opens when a site is blocked." />;
  if (failure) return <Quiet title={failure} />;
  if (!open) return <p className="lk-sr" aria-busy="true">Loading</p>;

  if (open.match === null) {
    return (
      <>
        <Quiet title={`${domain} is not blocked right now.`} action={<Button variant="primary" onClick={() => location.replace(original)} data-testid="continue">Continue to {domain}</Button>} />
        <Probe original={original} data={open} />
      </>
    );
  }

  const setLabel = snap ? (open.match.setIds.map((id) => snap.sets.find((s) => s.id === id)?.name).filter(Boolean)[0] ?? null) : null;
  const attemptNo = open.attemptNo ?? 1;
  const submit = async (v: OverrideValues): Promise<SubmitOutcome> => {
    if (!open.gateKey) return { kind: 'unreachable' };
    const r = await sendCommand<Granted>({ t: 'override.request', v: 1, gateKey: open.gateKey, category: v.category, reason: v.reason, durationMin: v.durationMin });
    if (r.ok) {
      setTimeout(() => location.replace(r.data.navigateTo), 400);
      return { kind: 'granted' };
    }
    if (r.error.code === 'INTERNAL') return { kind: 'unreachable' };
    const field = r.error.code === 'REASON_TOO_SHORT' ? 'reason' : r.error.code === 'DURATION_NOT_ALLOWED' ? 'duration' : undefined;
    return { kind: 'rejected', message: r.error.message, field };
  };

  return (
    <>
      <GateView
        domain={domain}
        setLabel={setLabel}
        attemptLine={attemptNo <= 1 ? 'You set this block to protect your focus.' : `Attempt ${attemptNo} in this tab.`}
        coolingEndsAt={open.coolingEndsAt ?? 0}
        coolingTotalSec={open.coolingOffSec ?? 0}
        now={now}
        alreadyAllowed={open.alreadyAllowed}
        reducedMotion={reduced}
        onReturn={() => void returnToFocus()}
        onContinue={() => location.replace(original)}
        requireReason={open.requireReason ?? true}
        minReasonLength={open.minReasonLength ?? 12}
        maxDurationMin={open.maxDurationMin ?? 15}
        onSubmit={submit}
      />
      <Probe original={original} data={open} />
    </>
  );
}

/** Machine-readable echo of the gate record. Visually hidden; the real-Chrome suite and assistive tech both may read it. */
function Probe({ original, data }: { original: string; data: GateOpen }) {
  return (
    <>
      <p className="lk-sr" data-testid="original">{original}</p>
      <p className="lk-sr" data-testid="gate">{JSON.stringify({ gateKey: data.gateKey, attemptNo: data.attemptNo, coolingEndsAt: data.coolingEndsAt })}</p>
    </>
  );
}

function Quiet({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <main className="lk-gate">
      <h1 className="lk-h1" data-testid="gate-error">{title}</h1>
      {action}
    </main>
  );
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}
