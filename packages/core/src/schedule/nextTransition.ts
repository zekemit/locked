import type { BlockSet } from '../types.ts';
import { isSetActiveAt } from './isSetActiveAt.ts';
import { addDays, localInstants, firstInstantAtOrAfter, offsetChangeInstants, type LocalClock } from './localClock.ts';

const DAY = 86_400_000;
export const HORIZON_DAYS = 8;

/**
 * The nearest instant after `now` (within the horizon) at which any schedule or focus-session set changes state.
 * Candidates are window boundaries plus DST jumps, then filtered by comparing the real state either side,
 * so merged windows, skipped hours and repeated hours never produce a spurious or duplicate transition.
 * Allowance sets are excluded: they are driven by the meter's own alarm.
 */
export function nextTransition(sets: readonly BlockSet[], clock: LocalClock, now: number, horizonDays = HORIZON_DAYS): number | null {
  const end = now + horizonDays * DAY;
  let best: number | null = null;
  const consider = (t: number) => {
    if (t > now && t <= end && (best === null || t < best)) best = t;
  };

  const relevant = sets.filter((s) => s.enabled && (s.mode === 'schedule' || s.mode === 'focus_session'));
  if (relevant.length === 0) return null;

  const dst = offsetChangeInstants(clock, now - DAY, end + DAY);
  const firstKey = clock.parts(now).dateKey;
  const changes = (set: BlockSet, t: number) => isSetActiveAt(set, { now: t - 1, clock }) !== isSetActiveAt(set, { now: t, clock });

  for (const set of relevant) {
    if (set.mode === 'focus_session') {
      if (set.sessionEndsAt !== undefined) consider(set.sessionEndsAt);
      continue;
    }
    const candidates = new Set<number>(dst);
    for (let i = -1; i <= horizonDays + 1; i++) {
      const key = addDays(firstKey, i);
      for (const w of set.schedules) {
        if (w.days.length === 0 || w.startMinute === w.endMinute) continue;
        for (const minute of [w.startMinute, w.endMinute]) {
          const exact = localInstants(clock, key, minute);
          if (exact.length > 0) for (const t of exact) candidates.add(t);
          else candidates.add(firstInstantAtOrAfter(clock, key, minute));
        }
      }
    }
    for (const t of candidates) if (t > now && t <= end && changes(set, t)) consider(t);
  }
  return best;
}
