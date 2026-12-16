import type { ScheduleDay } from '../types.ts';

/** Wall-clock view of an instant in some time zone. */
export interface LocalParts {
  /** `YYYY-MM-DD` in the zone. */
  readonly dateKey: string;
  readonly year: number;
  /** 1..12 */
  readonly month: number;
  readonly day: number;
  /** 0 = Sunday. */
  readonly weekday: ScheduleDay;
  /** Minutes since local midnight, 0..1439. */
  readonly minuteOfDay: number;
  readonly second: number;
  /** UTC offset in minutes at this instant (Kolkata = 330, Chatham = 765). */
  readonly offsetMin: number;
}

/** Injected so every schedule/alarm computation is deterministic and testable (U-SCH-04). */
export interface LocalClock {
  readonly timeZone: string;
  parts(ms: number): LocalParts;
}

const MIN = 60_000;
const DAY = 86_400_000;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function weekdayOfDateKey(dateKey: string): ScheduleDay {
  const [y, m, d] = parseDateKey(dateKey);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() as ScheduleDay;
}

export function parseDateKey(dateKey: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) throw new RangeError(`bad dateKey ${dateKey}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Calendar arithmetic on date keys; never touches a time zone, so DST cannot create or hide a day. */
export function addDays(dateKey: string, n: number): string {
  const [y, m, d] = parseDateKey(dateKey);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function createIntlClock(timeZone: string): LocalClock {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(timeZone, fmt);
  }
  const f = fmt;
  return {
    timeZone,
    parts(ms: number): LocalParts {
      const whole = Math.floor(ms / 1000) * 1000;
      const o: Record<string, number> = {};
      for (const p of f.formatToParts(whole)) if (p.type !== 'literal') o[p.type] = Number(p.value);
      const year = o.year as number;
      const month = o.month as number;
      const day = o.day as number;
      const hour = (o.hour as number) % 24;
      const minute = o.minute as number;
      const second = o.second as number;
      const localEpoch = Date.UTC(year, month - 1, day, hour, minute, second);
      return {
        dateKey: `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
        year,
        month,
        day,
        weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() as ScheduleDay,
        minuteOfDay: hour * 60 + minute,
        second,
        offsetMin: Math.round((localEpoch - whole) / MIN),
      };
    },
  };
}

/** Every instant (whole minutes) at which the wall clock reads `dateKey` `minute`. Empty for a skipped time, two for a repeated one. */
export function localInstants(clock: LocalClock, dateKey: string, minute: number): number[] {
  let key = dateKey;
  let min = minute;
  if (min >= 1440) {
    key = addDays(key, Math.floor(min / 1440));
    min %= 1440;
  }
  const [y, m, d] = parseDateKey(key);
  const guess = Date.UTC(y, m - 1, d, 0, min);
  const offsets = new Set<number>([clock.parts(guess - DAY).offsetMin, clock.parts(guess).offsetMin, clock.parts(guess + DAY).offsetMin]);
  const out = new Set<number>();
  for (const off of offsets) {
    const t = guess - off * MIN;
    const p = clock.parts(t);
    if (p.dateKey === key && p.minuteOfDay === min && p.second === 0) out.add(t);
  }
  return [...out].sort((a, b) => a - b);
}

/** First instant at which the wall clock is at or after `dateKey` `minute` (maps a skipped time to the DST jump). */
export function firstInstantAtOrAfter(clock: LocalClock, dateKey: string, minute: number): number {
  const exact = localInstants(clock, dateKey, minute);
  if (exact.length > 0) return exact[0] as number;
  let key = dateKey;
  let min = minute;
  if (min >= 1440) {
    key = addDays(key, Math.floor(min / 1440));
    min %= 1440;
  }
  const [y, m, d] = parseDateKey(key);
  const guess = Date.UTC(y, m - 1, d, 0, min);
  const target = guess;
  const localEpochMin = (t: number) => Math.floor(t / MIN) + clock.parts(t).offsetMin;
  let lo = Math.floor((guess - 16 * 3_600_000) / MIN);
  let hi = Math.floor((guess + 16 * 3_600_000) / MIN);
  const targetMin = Math.floor(target / MIN);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localEpochMin(mid * MIN) >= targetMin) hi = mid;
    else lo = mid;
  }
  return hi * MIN;
}

/** Local midnight that starts the next calendar day after `ms` (follows the calendar, never adds 24 h). */
export function nextLocalMidnight(clock: LocalClock, ms: number): number {
  const key = addDays(clock.parts(ms).dateKey, 1);
  return firstInstantAtOrAfter(clock, key, 0);
}

/** UTC-offset change instants (DST jumps) in [from, to], at minute precision. */
export function offsetChangeInstants(clock: LocalClock, from: number, to: number): number[] {
  const out: number[] = [];
  const step = 12 * 3_600_000;
  let prevT = from;
  let prevOff = clock.parts(prevT).offsetMin;
  for (let t = from + step; ; t += step) {
    const cur = Math.min(t, to);
    const off = clock.parts(cur).offsetMin;
    if (off !== prevOff) {
      let lo = Math.floor(prevT / MIN);
      let hi = Math.floor(cur / MIN);
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (clock.parts(mid * MIN).offsetMin === prevOff) lo = mid;
        else hi = mid;
      }
      out.push(hi * MIN);
    }
    prevT = cur;
    prevOff = off;
    if (cur >= to) break;
  }
  return out;
}
