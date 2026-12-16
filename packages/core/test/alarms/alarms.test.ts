import { describe, expect, it } from 'vitest';
import { LockedError } from '../../src/errors.ts';
import { ALARM_NAME_MAX_BYTES, alwAlarm, assertAlarmName, focusAlarm, ovrAlarm, parseAlarmName, utf8Bytes, ALARM_SCHED_NEXT, ALARM_SCHED_TICK, ALARM_STATS_ROLLUP } from '../../src/alarms/names.ts';
import { planAlarms, clampWhen, clampPeriod, type ExistingAlarm } from '../../src/alarms/planAlarms.ts';
import { createIntlClock } from '../../src/schedule/localClock.ts';
import type { ActiveOverride } from '../../src/types.ts';
import { mkSet, T, win } from '../helpers2.ts';

const UTC = createIntlClock('UTC');
const NOW = T('2026-06-01T12:00:30Z');
const ov = (id: string, expiresAt: number): ActiveOverride => ({ id, domain: 'secret-domain.example', scope: 'secret-domain.example', ruleId: 'r', setId: 'setAAAAAAAAA', grantedAt: NOW, expiresAt, dnrAllowRuleId: 20000 });

describe('U-ALM-01 alarm names', () => {
  it('names are ASCII, within the internal 128-byte budget, and carry no user data', () => {
    expect(ALARM_NAME_MAX_BYTES).toBe(128);
    const plan = planAlarms({
      now: NOW,
      clock: UTC,
      sets: [mkSet({ id: 'setAAAAAAAAA', schedules: [win([1], '13:00', '14:00')] }), mkSet({ id: 'setBBBBBBBBB', mode: 'focus_session', sessionEndsAt: NOW + 3_600_000 })],
      overrides: [ov('ovrAAAAAAAAA', NOW + 60_000)],
      metering: [{ setId: 'setCCCCCCCCC', remainingSec: 90 }],
      existing: [],
    });
    expect(plan.desired.length).toBeGreaterThanOrEqual(6);
    for (const a of plan.desired) {
      expect(utf8Bytes(a.name)).toBeLessThanOrEqual(128);
      expect(a.name).toMatch(/^(sched:(tick|next)|stats:rollup|(ovr|alw|focus):[A-Za-z0-9_-]{12})$/);
      expect(a.name).not.toMatch(/secret|example|reason/);
      expect([...a.name].every((c) => c.charCodeAt(0) < 128)).toBe(true);
    }
  });
  it('builders enforce the 12-character id charset', () => {
    expect(ovrAlarm('ovrAAAAAAAAA')).toBe('ovr:ovrAAAAAAAAA');
    expect(alwAlarm('setAAAAAAAAA')).toBe('alw:setAAAAAAAAA');
    expect(focusAlarm('setAAAAAAAAA')).toBe('focus:setAAAAAAAAA');
    for (const bad of ['short', 'ovrAAAAAAAAAA', 'ovr AAAAAAAAA', 'ovrAAAAAAAAé', 'reddit.com', '']) expect(() => ovrAlarm(bad)).toThrow(LockedError);
  });
  it('parseAlarmName round-trips and rejects foreign names', () => {
    expect(parseAlarmName('ovr:ovrAAAAAAAAA')).toEqual({ kind: 'ovr', id: 'ovrAAAAAAAAA' });
    expect(parseAlarmName(ALARM_SCHED_TICK)).toEqual({ kind: 'sched:tick' });
    expect(parseAlarmName(ALARM_SCHED_NEXT)).toEqual({ kind: 'sched:next' });
    expect(parseAlarmName(ALARM_STATS_ROLLUP)).toEqual({ kind: 'stats:rollup' });
    expect(parseAlarmName('ovr:short')).toBeNull();
    expect(parseAlarmName('nope')).toBeNull();
  });
});

describe('U-ALM-02 planAlarms', () => {
  const sets = [mkSet({ id: 'setAAAAAAAAA', schedules: [win([1], '13:00', '14:00')] }), mkSet({ id: 'setBBBBBBBBB', mode: 'focus_session', sessionEndsAt: NOW + 3_600_000 })];
  const base = { now: NOW, clock: UTC, sets, overrides: [ov('ovrAAAAAAAAA', NOW + 60_000)], metering: [{ setId: 'setCCCCCCCCC', remainingSec: 90 }], existing: [] as ExistingAlarm[] };
  it('derives the desired set from state', () => {
    const { desired } = planAlarms(base);
    const by = Object.fromEntries(desired.map((a) => [a.name, a]));
    expect(Object.keys(by).sort()).toEqual(['alw:setCCCCCCCCC', 'focus:setBBBBBBBBB', 'ovr:ovrAAAAAAAAA', 'sched:next', 'sched:tick', 'stats:rollup']);
    expect(by['sched:tick']).toMatchObject({ periodInMinutes: 1 });
    expect(by['ovr:ovrAAAAAAAAA']?.when).toBe(NOW + 60_000);
    expect(by['sched:next']?.when).toBe(T('2026-06-01T13:00:00Z'));
    expect(by['stats:rollup']?.when).toBe(T('2026-06-02T00:00:00Z'));
    expect(by['alw:setCCCCCCCCC']?.when).toBe(NOW + 90_000);
    expect(by['focus:setBBBBBBBBB']?.when).toBe(NOW + 3_600_000);
  });
  it('stats:rollup follows the calendar, not +24 h, across DST', () => {
    const ny = createIntlClock('America/New_York');
    const p = planAlarms({ ...base, clock: ny, now: T('2026-03-07T20:00:00Z') }); // 15:00 EST on the day before spring-forward
    expect(p.desired.find((a) => a.name === 'stats:rollup')?.when).toBe(T('2026-03-08T05:00:00Z')); // local midnight EST
    const q = planAlarms({ ...base, clock: ny, now: T('2026-03-08T12:00:00Z') });
    expect(q.desired.find((a) => a.name === 'stats:rollup')?.when).toBe(T('2026-03-09T04:00:00Z')); // 23 h day: midnight is +12 h, not +24
  });
  it('omits alarms that have nothing to do: no next transition, no metering, expired override, past focus end', () => {
    const p = planAlarms({ ...base, sets: [mkSet({ id: 'setAAAAAAAAA', mode: 'always' }), mkSet({ id: 'setBBBBBBBBB', mode: 'focus_session', sessionEndsAt: NOW - 1 })], overrides: [ov('ovrAAAAAAAAA', NOW)], metering: [] });
    expect(p.desired.map((a) => a.name).sort()).toEqual(['sched:tick', 'stats:rollup']);
  });
  it('diff: creates what is missing, clears what is stale, leaves matching alarms alone', () => {
    const first = planAlarms(base);
    const existing: ExistingAlarm[] = [
      ...first.desired.filter((a) => a.name !== 'sched:next').map((a) => ({ name: a.name, scheduledTime: a.when ?? NOW + 60_000, ...(a.periodInMinutes !== undefined ? { periodInMinutes: a.periodInMinutes } : {}) })),
      { name: 'ovr:oldAAAAAAAAA', scheduledTime: NOW + 5000 },
      { name: 'legacy-alarm', scheduledTime: NOW + 5000 },
    ];
    const p = planAlarms({ ...base, existing });
    expect(p.create.map((a) => a.name)).toEqual(['sched:next']);
    expect(p.clear.sort()).toEqual(['legacy-alarm', 'ovr:oldAAAAAAAAA']);
  });
  it('diff: re-creates an alarm whose time or period changed, tolerating sub-second drift', () => {
    const first = planAlarms(base);
    const mk = (shiftMs: number) => first.desired.map((a) => ({ name: a.name, scheduledTime: (a.when ?? NOW + 60_000) + (a.name === 'ovr:ovrAAAAAAAAA' ? shiftMs : 0), ...(a.periodInMinutes !== undefined ? { periodInMinutes: a.periodInMinutes } : {}) }));
    expect(planAlarms({ ...base, existing: mk(400) }).create).toEqual([]);
    expect(planAlarms({ ...base, existing: mk(5000) }).create.map((a) => a.name)).toEqual(['ovr:ovrAAAAAAAAA']);
    const wrongPeriod = mk(0).map((a) => (a.name === 'sched:tick' ? { ...a, periodInMinutes: 5 } : a));
    expect(planAlarms({ ...base, existing: wrongPeriod }).create.map((a) => a.name)).toEqual(['sched:tick']);
  });
  it('is deterministic: output order does not depend on input order', () => {
    const a = planAlarms(base).desired.map((x) => x.name);
    const b = planAlarms({ ...base, sets: [...sets].reverse() }).desired.map((x) => x.name);
    expect(b).toEqual(a);
    expect(a).toEqual([...a].sort());
  });
});

describe('U-ALM-03 timing clamps', () => {
  it('when is at least now + 1 s', () => {
    expect(clampWhen(NOW - 5000, NOW)).toBe(NOW + 1000);
    expect(clampWhen(NOW, NOW)).toBe(NOW + 1000);
    expect(clampWhen(NOW + 999, NOW)).toBe(NOW + 1000);
    expect(clampWhen(NOW + 1000, NOW)).toBe(NOW + 1000);
    expect(clampWhen(NOW + 90_000, NOW)).toBe(NOW + 90_000);
  });
  it('periodic alarms are at least 0.5 min by policy', () => {
    expect(clampPeriod(0.1)).toBe(0.5);
    expect(clampPeriod(0.5)).toBe(0.5);
    expect(clampPeriod(1)).toBe(1);
  });
  it('planAlarms never emits a time in the past or an under-clamped period', () => {
    const p = planAlarms({ now: NOW, clock: UTC, sets: [], overrides: [ov('ovrAAAAAAAAA', NOW + 10)], metering: [{ setId: 'setAAAAAAAAA', remainingSec: 0 }], existing: [] });
    for (const a of p.desired) {
      if (a.when !== undefined) expect(a.when).toBeGreaterThanOrEqual(NOW + 1000);
      if (a.periodInMinutes !== undefined) expect(a.periodInMinutes).toBeGreaterThanOrEqual(0.5);
    }
  });
});

describe('U-ALM-04 multibyte guard', () => {
  it('a name of 400 four-byte characters is rejected by the helper before it reaches Chrome', () => {
    const name = '😀'.repeat(400);
    expect(utf8Bytes(name)).toBe(1600);
    expect(() => assertAlarmName(name)).toThrow(LockedError);
    try {
      assertAlarmName(name);
    } catch (e) {
      expect((e as LockedError).code).toBe('INVALID_INPUT');
    }
  });
  it('byte length is measured in UTF-8, not UTF-16 code units', () => {
    expect(utf8Bytes('é')).toBe(2);
    expect(utf8Bytes('日')).toBe(3);
    expect(utf8Bytes('😀')).toBe(4);
    expect(utf8Bytes('abc')).toBe(3);
  });
  it('rejects non-ASCII and oversized names but accepts valid ones', () => {
    expect(() => assertAlarmName('ovr:ovrAAAAAAAAA')).not.toThrow();
    expect(() => assertAlarmName('é')).toThrow(LockedError);
    expect(() => assertAlarmName('a'.repeat(129))).toThrow(LockedError);
    expect(() => assertAlarmName('')).toThrow(LockedError);
  });
});
