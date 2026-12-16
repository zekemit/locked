import { describe, expect, it } from 'vitest';
import { createIntlClock, addDays, weekdayOfDateKey } from '../../src/schedule/localClock.ts';
import { isSetActiveAt } from '../../src/schedule/isSetActiveAt.ts';
import { nextTransition } from '../../src/schedule/nextTransition.ts';
import type { BlockSet } from '../../src/types.ts';
import { mkSet, T, win } from '../helpers2.ts';

const UTC = createIntlClock('UTC');
const NY = createIntlClock('America/New_York');
const active = (s: BlockSet, iso: string, clock = UTC) => isSetActiveAt(s, { now: T(iso), clock });

/** All transitions in [from, to) found by walking nextTransition. */
function walk(sets: BlockSet[], clock: typeof UTC, fromIso: string, toIso: string): string[] {
  const out: string[] = [];
  let cursor = T(fromIso);
  for (let i = 0; i < 50; i++) {
    const n = nextTransition(sets, clock, cursor);
    if (n === null || n >= T(toIso)) break;
    expect(n).toBeGreaterThan(cursor);
    out.push(new Date(n).toISOString());
    cursor = n;
  }
  return out;
}

describe('local clock helpers', () => {
  it('parts reports date, weekday, minute and offset', () => {
    const p = NY.parts(T('2026-03-08T07:00:00Z'));
    expect(p).toMatchObject({ dateKey: '2026-03-08', weekday: 0, minuteOfDay: 180, offsetMin: -240 });
    expect(UTC.parts(T('2026-06-01T09:30:15Z'))).toMatchObject({ dateKey: '2026-06-01', weekday: 1, minuteOfDay: 570, second: 15 });
  });
  it('dateKey arithmetic is calendar based', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(weekdayOfDateKey('2026-06-01')).toBe(1);
  });
});

describe('U-SCH-01 simple window Mon-Fri 09:00-17:00', () => {
  const s = mkSet({ schedules: [win([1, 2, 3, 4, 5], '09:00', '17:00')] });
  it('start inclusive, end exclusive', () => {
    expect(active(s, '2026-06-01T08:59:59.999Z')).toBe(false);
    expect(active(s, '2026-06-01T09:00:00.000Z')).toBe(true);
    expect(active(s, '2026-06-01T16:59:59.999Z')).toBe(true);
    expect(active(s, '2026-06-01T17:00:00.000Z')).toBe(false);
  });
  it('Saturday and Sunday are inactive', () => {
    expect(active(s, '2026-06-06T12:00:00Z')).toBe(false);
    expect(active(s, '2026-06-07T12:00:00Z')).toBe(false);
    expect(active(s, '2026-06-05T12:00:00Z')).toBe(true);
  });
});

describe('U-SCH-02 overnight window attributes to the start day', () => {
  const fri = mkSet({ schedules: [win([5], '22:00', '06:00')] });
  it('Fri 23:00 active; Sat 05:59 active; Sat 06:00 inactive; Sat 23:00 inactive when Sat not listed', () => {
    expect(active(fri, '2026-06-05T23:00:00Z')).toBe(true);
    expect(active(fri, '2026-06-06T05:59:59.999Z')).toBe(true);
    expect(active(fri, '2026-06-06T06:00:00Z')).toBe(false);
    expect(active(fri, '2026-06-06T23:00:00Z')).toBe(false);
    expect(active(fri, '2026-06-05T21:59:59Z')).toBe(false);
    expect(active(fri, '2026-06-05T05:00:00Z')).toBe(false); // Fri early morning belongs to Thursday's window
  });
  it('Sat 23:00 active only when Sat is listed', () => {
    const both = mkSet({ schedules: [win([5, 6], '22:00', '06:00')] });
    expect(active(both, '2026-06-06T23:00:00Z')).toBe(true);
    expect(active(both, '2026-06-07T05:00:00Z')).toBe(true);
  });
  it('Sunday wraps to Monday morning (week boundary)', () => {
    const sun = mkSet({ schedules: [win([0], '22:00', '06:00')] });
    expect(active(sun, '2026-06-08T03:00:00Z')).toBe(true); // Monday 03:00
    expect(active(sun, '2026-06-07T03:00:00Z')).toBe(false);
  });
});

describe('U-SCH-03 edge minutes', () => {
  it('endMinute 1440 ends at midnight; startMinute 0 starts at midnight', () => {
    const late = mkSet({ schedules: [{ days: [5], startMinute: 1320, endMinute: 1440 }] });
    expect(active(late, '2026-06-05T23:59:59.999Z')).toBe(true);
    expect(active(late, '2026-06-06T00:00:00Z')).toBe(false);
    const early = mkSet({ schedules: [{ days: [6], startMinute: 0, endMinute: 60 }] });
    expect(active(early, '2026-06-06T00:00:00Z')).toBe(true);
    expect(active(early, '2026-06-06T01:00:00Z')).toBe(false);
  });
  it('24h window covers its whole day and nothing else', () => {
    const all = mkSet({ schedules: [{ days: [3], startMinute: 0, endMinute: 1440 }] });
    expect(active(all, '2026-06-03T00:00:00Z')).toBe(true);
    expect(active(all, '2026-06-03T23:59:59.999Z')).toBe(true);
    expect(active(all, '2026-06-04T00:00:00Z')).toBe(false);
    expect(active(all, '2026-06-02T23:59:59Z')).toBe(false);
  });
  it('empty days array and zero-length window are never active', () => {
    expect(active(mkSet({ schedules: [{ days: [], startMinute: 0, endMinute: 1440 }] }), '2026-06-03T12:00:00Z')).toBe(false);
    const zero = mkSet({ schedules: [{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: 540, endMinute: 540 }] });
    for (const iso of ['2026-06-03T08:59:00Z', '2026-06-03T09:00:00Z', '2026-06-03T09:01:00Z']) expect(active(zero, iso)).toBe(false);
    expect(nextTransition([zero], UTC, T('2026-06-03T00:00:00Z'))).toBeNull();
  });
  it('no windows at all is inactive', () => expect(active(mkSet({ schedules: [] }), '2026-06-03T12:00:00Z')).toBe(false));
});

describe('U-SCH-04 DST spring-forward (America/New_York 2026-03-08)', () => {
  it('window 02:00-04:00 turns on and off exactly once each; the skipped hour does not double toggle', () => {
    const s = mkSet({ schedules: [win([0], '02:00', '04:00')] });
    expect(walk([s], NY, '2026-03-08T00:00:00Z', '2026-03-09T00:00:00Z')).toEqual(['2026-03-08T07:00:00.000Z', '2026-03-08T08:00:00.000Z']);
    expect(active(s, '2026-03-08T06:59:59Z', NY)).toBe(false);
    expect(active(s, '2026-03-08T07:00:00Z', NY)).toBe(true);
    expect(active(s, '2026-03-08T07:59:59Z', NY)).toBe(true);
    expect(active(s, '2026-03-08T08:00:00Z', NY)).toBe(false);
  });
  it('a window that starts inside the skipped hour starts at the transition instant', () => {
    const s = mkSet({ schedules: [win([0], '02:30', '03:30')] });
    expect(walk([s], NY, '2026-03-08T00:00:00Z', '2026-03-09T00:00:00Z')).toEqual(['2026-03-08T07:00:00.000Z', '2026-03-08T07:30:00.000Z']);
  });
  it('a window that ends inside the skipped hour ends at the transition instant', () => {
    const s = mkSet({ schedules: [win([0], '01:00', '02:30')] });
    expect(walk([s], NY, '2026-03-08T00:00:00Z', '2026-03-09T00:00:00Z')).toEqual(['2026-03-08T06:00:00.000Z', '2026-03-08T07:00:00.000Z']);
  });
});

describe('U-SCH-05 DST fall-back (2026-11-01) repeated hour', () => {
  it('a window spanning the repeated hour stays active with no transition at the repeat', () => {
    const s = mkSet({ schedules: [win([0], '01:00', '03:00')] });
    expect(walk([s], NY, '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z')).toEqual(['2026-11-01T05:00:00.000Z', '2026-11-01T08:00:00.000Z']);
  });
  it('a window inside the repeated hour toggles twice; transitions are strictly increasing and never repeat', () => {
    const s = mkSet({ schedules: [win([0], '01:30', '01:45')] });
    const got = walk([s], NY, '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z');
    expect(got).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-01T05:45:00.000Z', '2026-11-01T06:30:00.000Z', '2026-11-01T06:45:00.000Z']);
    expect(new Set(got).size).toBe(got.length);
  });
  it('walking a whole week of mixed sets is monotonic', () => {
    const sets = [mkSet({ id: 'setAAAAAAAAA', schedules: [win([0, 1, 2, 3, 4, 5, 6], '01:00', '02:00'), win([0], '00:30', '01:15')] }), mkSet({ id: 'setBBBBBBBBB', schedules: [win([6, 0], '22:00', '03:00')] })];
    const got = walk(sets, NY, '2026-10-28T00:00:00Z', '2026-11-05T00:00:00Z');
    expect(got.length).toBeGreaterThan(10);
    for (let i = 1; i < got.length; i++) expect(Date.parse(got[i] as string)).toBeGreaterThan(Date.parse(got[i - 1] as string));
  });
});

describe('U-SCH-06 nextTransition across sets', () => {
  it('returns the nearest boundary of any set', () => {
    const a = mkSet({ id: 'setAAAAAAAAA', schedules: [win([1], '09:00', '12:00')] });
    const b = mkSet({ id: 'setBBBBBBBBB', schedules: [win([1], '10:30', '11:00')] });
    expect(walk([a, b], UTC, '2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z')).toEqual([
      '2026-06-01T09:00:00.000Z',
      '2026-06-01T10:30:00.000Z',
      '2026-06-01T11:00:00.000Z',
      '2026-06-01T12:00:00.000Z',
    ]);
  });
  it('null when nothing can change: always, disabled, empty, allowance sets', () => {
    const now = T('2026-06-01T00:00:00Z');
    expect(nextTransition([mkSet({ mode: 'always' })], UTC, now)).toBeNull();
    expect(nextTransition([mkSet({ enabled: false, schedules: [win([1], '09:00', '10:00')] })], UTC, now)).toBeNull();
    expect(nextTransition([mkSet({ schedules: [] })], UTC, now)).toBeNull();
    expect(nextTransition([mkSet({ mode: 'daily_allowance', dailyAllowanceSec: 600 })], UTC, now)).toBeNull();
    expect(nextTransition([], UTC, now)).toBeNull();
  });
  it('crosses month and year boundaries', () => {
    const s = mkSet({ schedules: [win([5], '09:00', '10:00')] }); // Fridays; 2027-01-01 is a Friday
    expect(new Date(nextTransition([s], UTC, T('2026-12-31T23:00:00Z')) as number).toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(new Date(nextTransition([s], UTC, T('2027-01-01T10:00:00Z')) as number).toISOString()).toBe('2027-01-08T09:00:00.000Z');
    const m = mkSet({ schedules: [win([1], '00:00', '01:00')] });
    expect(new Date(nextTransition([m], UTC, T('2026-06-29T01:00:00Z')) as number).toISOString()).toBe('2026-07-06T00:00:00.000Z');
  });
  it('only looks 8 days ahead', () => {
    const s = mkSet({ mode: 'focus_session', sessionEndsAt: T('2026-06-20T00:00:00Z') });
    expect(nextTransition([s], UTC, T('2026-06-01T00:00:00Z'))).toBeNull();
    expect(nextTransition([s], UTC, T('2026-06-13T00:00:00Z'))).toBe(T('2026-06-20T00:00:00Z'));
  });
  it('is strictly after now', () => {
    const s = mkSet({ schedules: [win([1], '09:00', '10:00')] });
    expect(nextTransition([s], UTC, T('2026-06-01T09:00:00Z'))).toBe(T('2026-06-01T10:00:00Z'));
  });
});

describe('U-SCH-07 odd offsets', () => {
  it('Asia/Kolkata (+5:30)', () => {
    const c = createIntlClock('Asia/Kolkata');
    const s = mkSet({ schedules: [win([1], '09:00', '17:00')] });
    expect(walk([s], c, '2026-05-31T18:30:00Z', '2026-06-02T00:00:00Z')).toEqual(['2026-06-01T03:30:00.000Z', '2026-06-01T11:30:00.000Z']);
    expect(c.parts(T('2026-06-01T03:30:00Z')).offsetMin).toBe(330);
  });
  it('Pacific/Chatham (+12:45)', () => {
    const c = createIntlClock('Pacific/Chatham');
    const s = mkSet({ schedules: [win([1], '09:00', '17:00')] });
    expect(walk([s], c, '2026-06-14T00:00:00Z', '2026-06-16T00:00:00Z')).toEqual(['2026-06-14T20:15:00.000Z', '2026-06-15T04:15:00.000Z']);
    expect(c.parts(T('2026-06-14T20:15:00Z')).offsetMin).toBe(765);
  });
  it('Australia/Lord_Howe (30-minute DST shift)', () => {
    const c = createIntlClock('Australia/Lord_Howe');
    const s = mkSet({ schedules: [win([0], '02:15', '03:00')] }); // 02:15 does not exist on 2026-10-04
    expect(walk([s], c, '2026-10-03T00:00:00Z', '2026-10-04T00:00:00Z')).toEqual(['2026-10-03T15:30:00.000Z', '2026-10-03T16:00:00.000Z']);
    expect(c.parts(T('2026-10-03T15:29:00Z'))).toMatchObject({ minuteOfDay: 119, offsetMin: 630 });
    expect(c.parts(T('2026-10-03T15:30:00Z'))).toMatchObject({ minuteOfDay: 150, offsetMin: 660 });
  });
});

describe('U-SCH-08 merging, focus sessions, always', () => {
  it('overlapping windows merge (union semantics, no transition inside the overlap)', () => {
    const s = mkSet({ schedules: [win([1], '09:00', '12:00'), win([1], '11:00', '14:00')] });
    expect(walk([s], UTC, '2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z')).toEqual(['2026-06-01T09:00:00.000Z', '2026-06-01T14:00:00.000Z']);
    expect(active(s, '2026-06-01T11:30:00Z')).toBe(true);
  });
  it('adjacent windows merge too', () => {
    const s = mkSet({ schedules: [win([1], '09:00', '10:00'), win([1], '10:00', '11:00')] });
    expect(walk([s], UTC, '2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z')).toEqual(['2026-06-01T09:00:00.000Z', '2026-06-01T11:00:00.000Z']);
  });
  it('focus_session ends exactly at sessionEndsAt (boundary exclusive)', () => {
    const end = T('2026-06-01T10:00:00Z');
    const s = mkSet({ mode: 'focus_session', sessionEndsAt: end });
    expect(isSetActiveAt(s, { now: end - 1, clock: UTC })).toBe(true);
    expect(isSetActiveAt(s, { now: end, clock: UTC })).toBe(false);
    expect(nextTransition([s], UTC, end - 3600_000)).toBe(end);
    expect(nextTransition([s], UTC, end)).toBeNull();
    expect(isSetActiveAt(mkSet({ mode: 'focus_session' }), { now: 1, clock: UTC })).toBe(false);
  });
  it('mode always is always active, unless disabled', () => {
    expect(active(mkSet({ mode: 'always' }), '2026-06-01T00:00:00Z')).toBe(true);
    expect(active(mkSet({ mode: 'always', enabled: false }), '2026-06-01T00:00:00Z')).toBe(false);
  });
  it('daily_allowance is active once usage reaches the allowance', () => {
    const s = mkSet({ mode: 'daily_allowance', dailyAllowanceSec: 600 });
    expect(isSetActiveAt(s, { now: 0, clock: UTC, usedTodaySec: 599.999 })).toBe(false);
    expect(isSetActiveAt(s, { now: 0, clock: UTC, usedTodaySec: 600 })).toBe(true);
    expect(isSetActiveAt(s, { now: 0, clock: UTC })).toBe(false);
  });
});
