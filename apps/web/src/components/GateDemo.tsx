import { useState } from 'react';
import { GateView, useNow, type SubmitOutcome } from '@locked/ui';

const COOLING_MS = 3000;
const reduced = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// The demo grants every request: nothing is sent anywhere.
const demoSubmit = async (): Promise<SubmitOutcome> => ({ kind: 'granted' });

function Run({ onRestart }: { onRestart: () => void }) {
  const [start] = useState(() => Date.now());
  const now = useNow(0, 250);
  return (
    <GateView
      embedded
      domain="news.example"
      setLabel="Demo"
      attemptLine="This is a demo. Nothing is blocked and nothing is saved."
      coolingEndsAt={start + COOLING_MS}
      coolingTotalSec={COOLING_MS / 1000}
      now={now}
      reducedMotion={reduced()}
      onReturn={onRestart}
      requireReason
      minReasonLength={12}
      maxDurationMin={15}
      onSubmit={demoSubmit}
    />
  );
}

/** The real gate from `@locked/ui` with demo data and a three-second ring. Nothing here talks to the extension. "Return to Focus" restarts it. */
export function GateDemo() {
  const [round, setRound] = useState(0);
  return (
    <div data-testid="gate-demo">
      <Run key={round} onRestart={() => setRound((r) => r + 1)} />
    </div>
  );
}
