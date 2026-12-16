import { isExhausted } from '../allowance/meter.ts';
import type { BlockSet, ScheduleDay, TimeWindow } from '../types.ts';
import type { LocalClock, LocalParts } from './localClock.ts';

export interface ActivityContext {
  readonly now: number;
  readonly clock: LocalClock;
  /** Seconds already metered today for this set; only used by `daily_allowance`. */
  readonly usedTodaySec?: number;
}

/** Windows belong to their start day; an overnight window (end < start) runs into the next day. */
export function windowsActive(windows: readonly TimeWindow[], p: Pick<LocalParts, 'weekday' | 'minuteOfDay'>): boolean {
  const prev = ((p.weekday + 6) % 7) as ScheduleDay;
  for (const w of windows) {
    if (w.days.length === 0 || w.startMinute === w.endMinute) continue;
    if (w.startMinute < w.endMinute) {
      if (w.days.includes(p.weekday) && p.minuteOfDay >= w.startMinute && p.minuteOfDay < w.endMinute) return true;
    } else {
      if (w.days.includes(p.weekday) && p.minuteOfDay >= w.startMinute) return true;
      if (w.days.includes(prev) && p.minuteOfDay < w.endMinute) return true;
    }
  }
  return false;
}

/** Derived, never stored (architecture.md 5.1). */
export function isSetActiveAt(set: BlockSet, ctx: ActivityContext): boolean {
  if (!set.enabled) return false;
  switch (set.mode) {
    case 'always':
      return true;
    case 'schedule':
      return windowsActive(set.schedules, ctx.clock.parts(ctx.now));
    case 'focus_session':
      return set.sessionEndsAt !== undefined && ctx.now < set.sessionEndsAt;
    case 'daily_allowance':
      return set.dailyAllowanceSec !== undefined && isExhausted(set.dailyAllowanceSec, ctx.usedTodaySec ?? 0);
  }
}
