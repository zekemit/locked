import { useEffect, useRef, useState } from 'react';
import { cx } from '../cx.ts';

const R = 74;
const C = 2 * Math.PI * R;

export interface CoolingRingProps {
  /** Persisted end of the wait (ms since epoch), never an in-page counter. */
  endsAt: number;
  /** Total length of the wait in seconds. */
  totalSec: number;
  /** Current time in ms, already corrected for clock skew. */
  now: number;
  reducedMotion?: boolean | undefined;
}

/** Progress ring drawn with SVG attributes only. Reduced motion keeps the 1 s steps: the ring is information, not decoration. */
export function CoolingRing({ endsAt, totalSec, now, reducedMotion }: CoolingRingProps) {
  const remainingMs = Math.max(0, endsAt - now);
  const remainingSec = Math.ceil(remainingMs / 1000);
  const done = remainingMs <= 0;
  const fraction = totalSec <= 0 ? 0 : Math.min(1, remainingMs / (totalSec * 1000));
  return (
    <div className={cx('lk-ring', !done && !reducedMotion && 'lk-ring--breathing')} role="timer" aria-label="Cooling-off countdown" aria-live="off" data-testid="cooling-ring" data-remaining={remainingSec}>
      <svg className="lk-ring__svg" viewBox="0 0 160 160" aria-hidden="true" focusable="false">
        <circle className="lk-ring__track" cx="80" cy="80" r={R} strokeWidth="2" />
        <circle className="lk-ring__bar" cx="80" cy="80" r={R} strokeWidth="2" strokeDasharray={C} strokeDashoffset={C * (1 - fraction)} />
      </svg>
      <div className="lk-ring__value" aria-hidden="true">
        {remainingSec}
      </div>
    </div>
  );
}

/**
 * The only live announcements the cooling-off makes (V-A11Y-03): one when it starts and one when it completes.
 * The numeral itself is not live, so a screen reader is never read a countdown.
 */
export function useCoolingAnnouncements(active: boolean, done: boolean, totalSec: number): string {
  const [text, setText] = useState('');
  const said = useRef({ start: false, end: false });
  useEffect(() => {
    if (active && !done && !said.current.start) {
      said.current.start = true;
      setText(`Cooling-off started. ${totalSec} seconds before you can ask for an override.`);
    } else if (active && done && !said.current.end) {
      said.current.end = true;
      setText('Cooling-off finished. You can ask for an override now.');
    }
  }, [active, done, totalSec]);
  return text;
}
