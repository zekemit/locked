import { describe, expect, it } from 'vitest';
import { createIntlClock } from '../../src/schedule/localClock.ts';
import {
  applyCredits,
  exhaustAt,
  initialMeter,
  isExhausted,
  MAX_SLICE_SEC,
  reduceMeter,
  remainingSec,
  usedOn,
  type Credit,
  type MeterEvent,
  type MeterState,
  type MeterTarget,
} from '../../src/allowance/meter.ts';
import { T } from '../helpers2.ts';

const UTC = createIntlClock('UTC');
const NY = createIntlClock('America/New_York');
const t0 = T('2026-06-01T12:00:00Z');
const at = (sec: number) => t0 + sec * 1000;
const A: MeterTarget = { tabId: 1, domain: 'reddit.com', setIds: ['setAAAAAAAAA'], audible: false };
const B: MeterTarget = { tabId: 2, domain: 'x.com', setIds: ['setAAAAAAAAA'], audible: false };

function run(events: MeterEvent[], clock = UTC) {
  let state: MeterState = initialMeter();
  const credits: Credit[] = [];
  let tamper = false;
  for (const e of events) {
    const step = reduceMeter(state, e, clock);
    state = step.state;
    credits.push(...step.credits);
    tamper ||= step.tamper;
  }
  const total = (setId = 'setAAAAAAAAA') => Math.round(credits.filter((c) => c.setId === setId).reduce((n, c) => n + c.sec, 0) * 1000) / 1000;
  return { state, credits, tamper, total };
}

describe('U-ALW-01 depletion and exhaustion boundary', () => {
  it('slices sum', () => {
    const r = run([
      { type: 'target', now: at(0), target: A },
      { type: 'target', now: at(10), target: null },
      { type: 'target', now: at(100), target: A },
      { type: 'target', now: at(112.5), target: null },
    ]);
    expect(r.total()).toBe(22.5);
  });
  it('remaining is never negative and exhaustion is exactly at the allowance', () => {
    expect(remainingSec(600, 0)).toBe(600);
    expect(remainingSec(600, 599.5)).toBe(0.5);
    expect(remainingSec(600, 600)).toBe(0);
    expect(remainingSec(600, 9999)).toBe(0);
    expect(isExhausted(600, 599.999)).toBe(false);
    expect(isExhausted(600, 600)).toBe(true);
    expect(isExhausted(600, 601)).toBe(true);
    expect(isExhausted(600, 599.9999999)).toBe(true); // float dust must not leave a set open
  });
  it('exhaustAt is the instant the boundary alarm should fire', () => {
    expect(exhaustAt(at(0), 90.5)).toBe(at(90.5));
    expect(exhaustAt(at(0), 0)).toBe(at(0));
  });
});

describe('U-ALW-02 maxSliceSec cap', () => {
  it('a 2 h gap adds 120 s, not 7200 s', () => {
    expect(MAX_SLICE_SEC).toBe(120);
    const r = run([
      { type: 'target', now: at(0), target: A },
      { type: 'tick', now: at(7200) },
    ]);
    expect(r.total()).toBe(120);
  });
  it('after a capped flush the next slice starts from the flush time', () => {
    const r = run([
      { type: 'target', now: at(0), target: A },
      { type: 'tick', now: at(7200) },
      { type: 'tick', now: at(7230) },
    ]);
    expect(r.total()).toBe(150);
  });
});

describe('U-ALW-03 idle, locked and audible state table', () => {
  const table: Array<[string, MeterEvent[], number, number?]> = [
    ['focus then switch away', [{ type: 'target', now: at(0), target: A }, { type: 'target', now: at(30), target: null }], 30],
    [
      'idle stops the clock, active resumes it',
      [
        { type: 'target', now: at(0), target: A },
        { type: 'idle', now: at(20), state: 'idle' },
        { type: 'idle', now: at(100), state: 'active' },
        { type: 'target', now: at(130), target: null },
      ],
      50,
    ],
    [
      'locked stops the clock',
      [
        { type: 'target', now: at(0), target: A },
        { type: 'idle', now: at(10), state: 'locked' },
        { type: 'idle', now: at(50), state: 'active' },
        { type: 'target', now: at(60), target: null },
      ],
      20,
    ],
    [
      'audible background tab keeps counting through idle',
      [
        { type: 'target', now: at(0), target: { ...A, audible: true } },
        { type: 'idle', now: at(10), state: 'idle' },
        { type: 'target', now: at(40), target: null },
      ],
      40,
    ],
    [
      'audible tab stops when the screen locks',
      [
        { type: 'target', now: at(0), target: { ...A, audible: true } },
        { type: 'idle', now: at(10), state: 'locked' },
        { type: 'target', now: at(40), target: null },
      ],
      10,
    ],
    [
      'ticks checkpoint without double counting',
      [
        { type: 'target', now: at(0), target: A },
        { type: 'tick', now: at(60) },
        { type: 'tick', now: at(120) },
        { type: 'target', now: at(150), target: null },
      ],
      150,
    ],
    [
      'window blur then refocus',
      [
        { type: 'target', now: at(0), target: A },
        { type: 'target', now: at(25), target: null },
        { type: 'target', now: at(100), target: A },
        { type: 'target', now: at(105), target: null },
      ],
      30,
    ],
    [
      'switching targets while idle credits nothing to the new target until active',
      [
        { type: 'target', now: at(0), target: A },
        { type: 'idle', now: at(5), state: 'idle' },
        { type: 'target', now: at(10), target: B },
        { type: 'idle', now: at(20), state: 'active' },
        { type: 'target', now: at(30), target: null },
      ],
      15,
    ],
  ];
  it('has the 8 documented sequences', () => expect(table).toHaveLength(8));
  it.each(table)('%s', (_name, events, expected) => {
    expect(run(events).total()).toBe(expected);
  });
  it('credits carry the domain and are attributed to the right target', () => {
    const r = run(table[7]![1]);
    expect(r.credits.filter((c) => c.domain === 'reddit.com').reduce((n, c) => n + c.sec, 0)).toBe(5);
    expect(r.credits.filter((c) => c.domain === 'x.com').reduce((n, c) => n + c.sec, 0)).toBe(10);
  });
});

describe('U-ALW-04 midnight rollover splits a running slice', () => {
  it('UTC: seconds before and after midnight go to the right dateKey', () => {
    const start = T('2026-06-01T23:59:30Z');
    const r = run([
      { type: 'target', now: start, target: A },
      { type: 'tick', now: start + 60_000 },
    ]);
    const byDay = Object.fromEntries(r.credits.map((c) => [c.dateKey, c.sec]));
    expect(byDay).toEqual({ '2026-06-01': 30, '2026-06-02': 30 });
  });
  it('local midnight in America/New_York', () => {
    const start = T('2026-06-02T03:59:45Z'); // 23:59:45 EDT
    const r = run([{ type: 'target', now: start, target: A }, { type: 'tick', now: start + 30_000 }], NY);
    const byDay = Object.fromEntries(r.credits.map((c) => [c.dateKey, c.sec]));
    expect(byDay).toEqual({ '2026-06-01': 15, '2026-06-02': 15 });
  });
  it('millisecond-exact split', () => {
    const start = T('2026-06-01T23:59:59.500Z');
    const r = run([{ type: 'target', now: start, target: A }, { type: 'tick', now: start + 1000 }]);
    expect(Object.fromEntries(r.credits.map((c) => [c.dateKey, c.sec]))).toEqual({ '2026-06-01': 0.5, '2026-06-02': 0.5 });
  });
});

describe('U-ALW-05 DST days and clock tampering', () => {
  it('day keys are right at the edges of a 23 h day (2026-03-08, New York)', () => {
    expect(NY.parts(T('2026-03-09T03:59:59Z')).dateKey).toBe('2026-03-08');
    expect(NY.parts(T('2026-03-09T04:00:00Z')).dateKey).toBe('2026-03-09');
    expect(NY.parts(T('2026-03-08T05:00:00Z')).dateKey).toBe('2026-03-08');
    expect(NY.parts(T('2026-03-08T04:59:59Z')).dateKey).toBe('2026-03-07');
  });
  it('day keys are right at the edges of a 25 h day (2026-11-01, New York)', () => {
    expect(NY.parts(T('2026-11-02T04:59:59Z')).dateKey).toBe('2026-11-01');
    expect(NY.parts(T('2026-11-02T05:00:00Z')).dateKey).toBe('2026-11-02');
    expect(NY.parts(T('2026-11-01T04:00:00Z')).dateKey).toBe('2026-11-01');
  });
  it('a slice that crosses the DST jump stays on one day key', () => {
    const start = T('2026-03-08T06:59:30Z');
    const r = run([{ type: 'target', now: start, target: A }, { type: 'tick', now: start + 60_000 }], NY);
    expect(r.credits.map((c) => c.dateKey)).toEqual(['2026-03-08']);
    expect(r.total()).toBe(60);
  });
  it('a system clock moved backwards is ignored and sets the tamper flag', () => {
    const r = run([
      { type: 'target', now: at(100), target: A },
      { type: 'tick', now: at(40) },
    ]);
    expect(r.total()).toBe(0);
    expect(r.tamper).toBe(true);
    const after = run([
      { type: 'target', now: at(100), target: A },
      { type: 'tick', now: at(40) },
      { type: 'tick', now: at(70) },
    ]);
    expect(after.total()).toBe(30); // accrual resumes from the new clock
  });
});

describe('U-ALW-06 sets are independent', () => {
  it('a domain in two sets credits both; a domain in one set credits only that set', () => {
    const both: MeterTarget = { tabId: 1, domain: 'reddit.com', setIds: ['setAAAAAAAAA', 'setBBBBBBBBB'], audible: false };
    const only: MeterTarget = { tabId: 2, domain: 'x.com', setIds: ['setAAAAAAAAA'], audible: false };
    const r = run([
      { type: 'target', now: at(0), target: both },
      { type: 'target', now: at(60), target: only },
      { type: 'target', now: at(90), target: null },
    ]);
    expect(r.total('setAAAAAAAAA')).toBe(90);
    expect(r.total('setBBBBBBBBB')).toBe(60);
  });
  it('applyCredits aggregates per day and per set; an exhausted set re-arms the next day', () => {
    const r = run([
      { type: 'target', now: T('2026-06-01T23:58:00Z'), target: { ...A, setIds: ['setAAAAAAAAA'] } },
      { type: 'tick', now: T('2026-06-02T00:01:00Z') },
    ]);
    const usage = applyCredits({}, r.credits);
    // 23:58:00 -> 00:01:00 is a 180 s gap: the 120 s cap credits 23:58:00..00:00:00 to day one only
    expect(usedOn(usage, '2026-06-01', 'setAAAAAAAAA')).toBe(120);
    expect(usedOn(usage, '2026-06-02', 'setAAAAAAAAA')).toBe(0);
    expect(usedOn(usage, '2026-06-01', 'setBBBBBBBBB')).toBe(0);
    const day1 = applyCredits({}, [{ setId: 'setAAAAAAAAA', domain: 'x', dateKey: '2026-06-01', sec: 600 }]);
    expect(isExhausted(600, usedOn(day1, '2026-06-01', 'setAAAAAAAAA'))).toBe(true);
    expect(isExhausted(600, usedOn(day1, '2026-06-02', 'setAAAAAAAAA'))).toBe(false);
  });
  it('applyCredits is pure (does not mutate its input)', () => {
    const base = { '2026-06-01': { setAAAAAAAAA: 10 } };
    const next = applyCredits(base, [{ setId: 'setAAAAAAAAA', domain: 'x', dateKey: '2026-06-01', sec: 5 }]);
    expect(base['2026-06-01'].setAAAAAAAAA).toBe(10);
    expect(next['2026-06-01']!.setAAAAAAAAA).toBe(15);
  });
});
