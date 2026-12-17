import { useEffect, useRef, useState } from 'react';
import { Button } from '../primitives/primitives.tsx';
import { CoolingRing, useCoolingAnnouncements } from './CoolingRing.tsx';
import { OverrideForm, type OverrideFormProps } from './OverrideForm.tsx';

export interface GateViewProps extends Omit<OverrideFormProps, 'domain'> {
  domain: string;
  /** "Deep Work", or null when the match has no name to show. */
  setLabel: string | null;
  attemptLine: string;
  coolingEndsAt: number;
  coolingTotalSec: number;
  /** Current time in ms, skew-corrected by the page. */
  now: number;
  alreadyAllowed?: boolean | undefined;
  reducedMotion?: boolean | undefined;
  onReturn: () => void;
  onContinue?: (() => void) | undefined;
  /** A demo inside another page (the hub): a labelled region instead of `main`, a level-2 heading, and no focus grab on mount. */
  embedded?: boolean | undefined;
}

/** The blocked-page gate. Pure presentation: every number it shows comes from persisted state handed in as props. */
export function GateView(p: GateViewProps) {
  const done = p.now >= p.coolingEndsAt;
  const [open, setOpen] = useState(false);
  const returnRef = useRef<HTMLButtonElement>(null);
  const announcement = useCoolingAnnouncements(p.coolingTotalSec > 0, done, p.coolingTotalSec);
  const remaining = Math.max(0, Math.ceil((p.coolingEndsAt - p.now) / 1000));

  useEffect(() => {
    if (!p.embedded) returnRef.current?.focus();
  }, [p.embedded]);

  const Shell = p.embedded ? 'section' : 'main';
  const Heading = p.embedded ? 'h2' : 'h1';
  return (
    <Shell className={p.embedded ? 'lk-gate lk-gate--embedded' : 'lk-gate'} data-testid="gate-view" {...(p.embedded ? { 'aria-label': 'Gate preview' } : {})}>
      <header className="lk-gate__head">
        {p.setLabel && <p className="lk-label lk-mono lk-secondary">{p.setLabel}</p>}
        <Heading className="lk-h1 lk-gate__domain" data-testid="gate-domain">
          {p.domain}
        </Heading>
        <p className="lk-secondary">{p.attemptLine}</p>
      </header>

      {p.coolingTotalSec > 0 && <CoolingRing endsAt={p.coolingEndsAt} totalSec={p.coolingTotalSec} now={p.now} reducedMotion={p.reducedMotion} />}
      <p role="status" aria-live="polite" className="lk-sr" data-testid="gate-announce">
        {announcement}
      </p>

      <div className="lk-gate__actions">
        <Button ref={returnRef} variant="primary" large onClick={p.onReturn} data-testid="return">
          Return to Focus
        </Button>
        {p.alreadyAllowed ? (
          <Button variant="text" onClick={p.onContinue} data-testid="continue">
            Continue to {p.domain}
          </Button>
        ) : open ? null : done ? (
          <Button variant="text" onClick={() => setOpen(true)} data-testid="open-override">
            Request temporary override
          </Button>
        ) : (
          <p className="lk-gate__wait" data-testid="wait">
            Override available in {remaining}s
          </p>
        )}
      </div>

      {open && !p.alreadyAllowed && (
        <OverrideForm domain={p.domain} requireReason={p.requireReason} minReasonLength={p.minReasonLength} maxDurationMin={p.maxDurationMin} onSubmit={p.onSubmit} />
      )}
    </Shell>
  );
}
