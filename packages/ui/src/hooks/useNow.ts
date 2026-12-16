import { useEffect, useState } from 'react';

/** Re-renders once per interval with the current (skew-corrected) time. Hidden tabs keep the persisted end time, so nothing pauses. */
export function useNow(skewMs = 0, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now() + skewMs);
  useEffect(() => {
    setNow(Date.now() + skewMs);
    const id = setInterval(() => setNow(Date.now() + skewMs), intervalMs);
    return () => clearInterval(id);
  }, [skewMs, intervalMs]);
  return now;
}
