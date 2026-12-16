import { describe, expect, it } from 'vitest';
import { LockedError } from '../../src/errors.ts';
import { GATE_EVENTS, GATE_STATES, GATE_TRANSITIONS, gateNext, type GateEventType, type GateState } from '../../src/override/machine.ts';
import {
  checkCooling,
  friction,
  isOverrideActive,
  newGate,
  pruneOverrides,
  requestOverride,
  validateCategory,
  validateDuration,
  validateReason,
  type OverrideRequest,
} from '../../src/override/validate.ts';
import { classifyEdit } from '../../src/override/weakening.ts';
import type { ActiveOverride, BlockRule, BlockSet } from '../../src/types.ts';
import { mkRule } from '../helpers.ts';
import { mkSet, win } from '../helpers2.ts';

describe('U-OVR-01 gate state machine', () => {
  const legal: Array<[GateState, GateEventType, GateState]> = [
    ['LOADING', 'loaded', 'COOLING'],
    ['LOADING', 'loadedReady', 'READY'],
    ['COOLING', 'cooled', 'READY'],
    ['READY', 'openForm', 'EDITING'],
    ['EDITING', 'submit', 'SUBMITTING'],
    ['SUBMITTING', 'accepted', 'GRANTED'],
    ['SUBMITTING', 'rejected', 'EDITING'],
    ['SUBMITTING', 'unreachable', 'EDITING'],
    ['COOLING', 'returnToFocus', 'RETURNED'],
    ['READY', 'returnToFocus', 'RETURNED'],
    ['EDITING', 'returnToFocus', 'RETURNED'],
    ['GRANTED', 'expire', 'EXPIRED'],
  ];
  it('every legal transition passes', () => {
    for (const [from, ev, to] of legal) expect(gateNext(from, ev), `${from} --${ev}-->`).toBe(to);
  });
  it('every illegal (state, event) pair throws a typed error', () => {
    const legalKeys = new Set(legal.map(([f, e]) => `${f}|${e}`));
    let illegal = 0;
    for (const s of GATE_STATES) {
      for (const e of GATE_EVENTS) {
        if (legalKeys.has(`${s}|${e}`)) continue;
        illegal += 1;
        try {
          gateNext(s, e);
          throw new Error(`${s} --${e}--> should have thrown`);
        } catch (err) {
          expect(err).toBeInstanceOf(LockedError);
          expect((err as LockedError).code).toBe('INTERNAL');
          expect((err as LockedError).detail).toBe('ILLEGAL_TRANSITION');
        }
      }
    }
    expect(illegal).toBe(GATE_STATES.length * GATE_EVENTS.length - legal.length);
  });
  it('the exported table matches the legal list and terminal states have no exits', () => {
    for (const [from, ev, to] of legal) expect(GATE_TRANSITIONS[from][ev]).toBe(to);
    for (const terminal of ['RETURNED', 'EXPIRED'] as const) expect(Object.keys(GATE_TRANSITIONS[terminal])).toHaveLength(0);
  });
});

const set = (over: Partial<BlockSet> = {}) => mkSet({ mode: 'always', ...over });
const baseReq = (over: Partial<OverrideRequest> = {}): OverrideRequest => ({
  now: 1_000_000,
  gate: { startedAt: 1_000_000 - 20_000, endsAt: 0 /* ignored: never trusted */ },
  sets: [set({ coolingOffSec: 10 })],
  scope: 'reddit.com',
  domain: 'reddit.com',
  ruleId: 'ruleAAAAAAAA',
  setId: 'setAAAAAAAAA',
  url: 'https://reddit.com/r/all',
  category: 'urgent_work',
  reason: 'Need to answer a client question',
  durationMin: 15,
  existing: [],
  ids: { overrideId: 'ovrAAAAAAAAA', logId: 'logAAAAAAAAA', allowRuleId: 20000 },
  incognito: false,
  ...over,
});

describe('U-OVR-02 cooling-off is enforced from persisted startedAt', () => {
  it('rejects at endsAt-1ms and accepts at endsAt', () => {
    const startedAt = 5_000_000;
    const gate = { startedAt, endsAt: startedAt + 1 };
    const early = requestOverride(baseReq({ now: startedAt + 10_000 - 1, gate }));
    expect(early.ok).toBe(false);
    expect(!early.ok && early.error.code).toBe('COOLING_OFF_ACTIVE');
    const ok = requestOverride(baseReq({ now: startedAt + 10_000, gate }));
    expect(ok.ok).toBe(true);
  });
  it('a client-claimed endsAt in the past does not shorten the wait', () => {
    const r = requestOverride(baseReq({ now: 5_000_001, gate: { startedAt: 5_000_000, endsAt: 1 } }));
    expect(!r.ok && r.error.code).toBe('COOLING_OFF_ACTIVE');
  });
  it('a missing gate is a cooling-off failure, not a bypass', () => {
    const r = requestOverride(baseReq({ gate: null }));
    expect(!r.ok && r.error.code).toBe('COOLING_OFF_ACTIVE');
  });
  it('checkCooling reports remaining time and ready', () => {
    expect(checkCooling({ startedAt: 1000, endsAt: 0 }, 1000, 10)).toEqual({ status: 'cooling', remainingMs: 10_000 });
    expect(checkCooling({ startedAt: 1000, endsAt: 0 }, 10_999, 10)).toEqual({ status: 'cooling', remainingMs: 1 });
    expect(checkCooling({ startedAt: 1000, endsAt: 0 }, 11_000, 10)).toEqual({ status: 'ready' });
    expect(checkCooling({ startedAt: 1000, endsAt: 0 }, 1000, 0)).toEqual({ status: 'ready' });
  });
  it('a clock moved backwards restarts cooling-off from the new time', () => {
    const c = checkCooling({ startedAt: 5_000_000, endsAt: 0 }, 4_000_000, 10);
    expect(c).toEqual({ status: 'restart', gate: { startedAt: 4_000_000, endsAt: 4_010_000 } });
    const r = requestOverride(baseReq({ now: 4_000_000, gate: { startedAt: 5_000_000, endsAt: 0 } }));
    expect(!r.ok && r.error.code).toBe('COOLING_OFF_ACTIVE');
  });
  it('newGate derives endsAt from the strictest friction', () => {
    expect(newGate(1000, 12)).toEqual({ startedAt: 1000, endsAt: 13_000 });
  });
});

describe('U-OVR-03 reason validation', () => {
  const v = (s: string, min = 12) => validateReason(s, min);
  it('accepts a normal reason and trims it', () => {
    const r = v('  Need to answer a client question  ');
    expect(r.ok && r.value).toBe('Need to answer a client question');
  });
  it.each([
    ['too short', 'a b c'],
    ['two words', 'urgent thing'],
    ['repeated single character', 'aaaaaaaaaaaa'],
    ['whitespace padding', '   a   a   a   a   '],
    ['few unique characters', 'aa aa aa aa aa aa'],
    ['empty', ''],
    ['only whitespace', '            '],
  ])('rejects %s', (_n, s) => {
    const r = v(s);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe('REASON_TOO_SHORT');
  });
  it.each([
    ['CJK', '需要回复客户的紧急问题请稍等'],
    ['emoji', 'Need cash 💸 for the refund today'],
    ['RTL Hebrew', 'אני צריך לבדוק את החשבון שלי עכשיו'],
    ['RTL Arabic', 'أحتاج إلى التحقق من حسابي الآن بسرعة'],
    ['accented Latin', 'Necesito consultar el artículo del jefe'],
  ])('accepts %s', (_n, s) => {
    const r = v(s);
    expect(r.ok, s).toBe(true);
  });
  it('honours a different minimum length', () => {
    expect(v('I need the docs now', 30).ok).toBe(false);
    expect(v('I need the docs now', 10).ok).toBe(true);
  });
  it('when the set does not require a reason, an empty reason is fine', () => {
    const r = requestOverride(baseReq({ sets: [set({ requireOverrideReason: false })], reason: '' }));
    expect(r.ok).toBe(true);
  });
});

describe('U-OVR-04 duration and category', () => {
  it('duration must be in {5,15,30} and within the set maximum', () => {
    expect(validateDuration(5, [set({ maxOverrideDurationMin: 15 })]).ok).toBe(true);
    expect(validateDuration(15, [set({ maxOverrideDurationMin: 15 })]).ok).toBe(true);
    for (const bad of [0, 1, 10, 20, 31, -5, 15.5, Number.NaN]) {
      const r = validateDuration(bad, [set({ maxOverrideDurationMin: 30 })]);
      expect(r.ok, String(bad)).toBe(false);
      expect(!r.ok && r.error.code).toBe('DURATION_NOT_ALLOWED');
    }
    const over = validateDuration(30, [set({ maxOverrideDurationMin: 15 })]);
    expect(!over.ok && over.error.code).toBe('DURATION_NOT_ALLOWED');
    expect(validateDuration(30, [set({ maxOverrideDurationMin: 30 })]).ok).toBe(true);
  });
  it('category must be in the enum', () => {
    for (const c of ['urgent_work', 'quick_lookup', 'communication', 'intentional_break', 'misclassified', 'other']) expect(validateCategory(c).ok).toBe(true);
    const r = validateCategory('because');
    expect(!r.ok && r.error.code).toBe('INVALID_INPUT');
  });
});

describe('U-OVR-05 expiry, prune, one per scope', () => {
  const ov = (over: Partial<ActiveOverride> = {}): ActiveOverride => ({
    id: 'ovrAAAAAAAAA',
    domain: 'reddit.com',
    scope: 'reddit.com',
    ruleId: 'ruleAAAAAAAA',
    setId: 'setAAAAAAAAA',
    grantedAt: 0,
    expiresAt: 1000,
    dnrAllowRuleId: 20000,
    ...over,
  });
  it('expiresAt is exclusive', () => {
    expect(isOverrideActive(ov(), 999)).toBe(true);
    expect(isOverrideActive(ov(), 1000)).toBe(false);
  });
  it('prune is idempotent and returns what expired', () => {
    const list = [ov({ id: 'ovrAAAAAAAAA', expiresAt: 1000 }), ov({ id: 'ovrBBBBBBBBB', expiresAt: 5000, scope: 'x.com', dnrAllowRuleId: 20001 })];
    const first = pruneOverrides(list, 2000);
    expect(first.active.map((o) => o.id)).toEqual(['ovrBBBBBBBBB']);
    expect(first.expired.map((o) => o.id)).toEqual(['ovrAAAAAAAAA']);
    const second = pruneOverrides(first.active, 2000);
    expect(second.active).toEqual(first.active);
    expect(second.expired).toEqual([]);
  });
  it('a re-request for an active scope returns the existing override', () => {
    const existing = ov({ expiresAt: 1_000_000 + 60_000 });
    const r = requestOverride(baseReq({ existing: [existing] }));
    expect(r.ok && r.value.kind).toBe('existing');
    expect(r.ok && r.value.override).toEqual(existing);
  });
  it('an expired override for the same scope does not block a new grant', () => {
    const r = requestOverride(baseReq({ existing: [ov({ expiresAt: 1_000_000 })] }));
    expect(r.ok && r.value.kind).toBe('granted');
  });
  it('a grant computes expiry from now and the duration, and writes a log entry', () => {
    const r = requestOverride(baseReq({ durationMin: 5, incognito: true }));
    expect(r.ok).toBe(true);
    if (!r.ok || r.value.kind !== 'granted') return;
    expect(r.value.override).toMatchObject({ id: 'ovrAAAAAAAAA', scope: 'reddit.com', grantedAt: 1_000_000, expiresAt: 1_000_000 + 5 * 60_000, dnrAllowRuleId: 20000 });
    expect(r.value.log).toMatchObject({ id: 'logAAAAAAAAA', category: 'urgent_work', durationMin: 5, incognito: true, attemptedUrl: 'https://reddit.com/r/all', coolingOffCompletedSec: 20 });
  });
});

describe('U-OVR-06 overlapping rules', () => {
  it('friction is the strictest among matching sets', () => {
    const f = friction([
      set({ coolingOffSec: 10, requireOverrideReason: false, minReasonLength: 5, maxOverrideDurationMin: 30 }),
      set({ id: 'setBBBBBBBBB', coolingOffSec: 30, requireOverrideReason: true, minReasonLength: 20, maxOverrideDurationMin: 15 }),
    ]);
    expect(f).toEqual({ coolingOffSec: 30, requireReason: true, minReasonLength: 20, maxDurationMin: 15 });
  });
  it('the request is validated against the strictest set', () => {
    const sets = [set({ coolingOffSec: 10 }), set({ id: 'setBBBBBBBBB', coolingOffSec: 30, minReasonLength: 30 })];
    const tooSoon = requestOverride(baseReq({ sets, now: 1_000_000, gate: { startedAt: 1_000_000 - 20_000, endsAt: 0 } }));
    expect(!tooSoon.ok && tooSoon.error.code).toBe('COOLING_OFF_ACTIVE');
    const shortReason = requestOverride(baseReq({ sets, gate: { startedAt: 1_000_000 - 40_000, endsAt: 0 }, reason: 'Need to answer a client' }));
    expect(!shortReason.ok && shortReason.error.code).toBe('REASON_TOO_SHORT');
  });
  it('friction of no sets falls back to safe defaults', () => {
    expect(friction([])).toEqual({ coolingOffSec: 10, requireReason: true, minReasonLength: 12, maxDurationMin: 15 });
  });
});

describe('U-OVR-07 weakening-edit classifier', () => {
  const sA = set({ id: 'setAAAAAAAAA', mode: 'schedule', schedules: [win([1, 2, 3, 4, 5], '09:00', '17:00')], coolingOffSec: 20, minReasonLength: 12, maxOverrideDurationMin: 15 });
  const rA: BlockRule = mkRule('reddit.com', { id: 'ruleAAAAAAAA' });
  const before = { sets: [sA], rules: [rA] };
  const kinds = (b: typeof before, a: typeof before) => classifyEdit(b, a).reasons.map((r) => r.kind).sort();

  it('identical configs are not weakening', () => expect(classifyEdit(before, before)).toEqual({ weakening: false, reasons: [] }));

  it('weakening: remove rule', () => {
    expect(kinds(before, { sets: [sA], rules: [] })).toEqual(['rule_removed']);
  });
  it('weakening: disable a rule', () => {
    expect(kinds(before, { sets: [sA], rules: [{ ...rA, enabled: false }] })).toEqual(['rule_disabled']);
  });
  it('weakening: replace a rule pattern with a narrower one, but not with a broader one', () => {
    expect(kinds(before, { sets: [sA], rules: [{ ...rA, pattern: 'old.reddit.com' }] })).toEqual(['rule_narrowed']);
    expect(kinds(before, { sets: [sA], rules: [{ ...rA, pattern: 'reddit.com/r/all', matchType: 'path_prefix' }] })).toEqual(['rule_narrowed']);
    const strongerRule = { ...rA, pattern: 'example.com' };
    expect(kinds({ sets: [sA], rules: [strongerRule] }, { sets: [sA], rules: [{ ...strongerRule, pattern: 'example.com' }] })).toEqual([]);
  });
  it('weakening: disable a set', () => {
    expect(kinds(before, { sets: [{ ...sA, enabled: false }], rules: [rA] })).toEqual(['set_disabled']);
  });
  it('weakening: remove a set', () => {
    expect(kinds(before, { sets: [], rules: [rA] })).toContain('set_removed');
  });
  it('weakening: schedule loses blocked time', () => {
    const shorter = { ...sA, schedules: [win([1, 2, 3, 4, 5], '09:00', '16:00')] };
    expect(kinds(before, { sets: [shorter], rules: [rA] })).toEqual(['schedule_reduced']);
    const fewerDays = { ...sA, schedules: [win([1, 2, 3, 4], '09:00', '17:00')] };
    expect(kinds(before, { sets: [fewerDays], rules: [rA] })).toEqual(['schedule_reduced']);
    const shifted = { ...sA, schedules: [win([1, 2, 3, 4, 5], '10:00', '18:00')] };
    expect(kinds(before, { sets: [shifted], rules: [rA] })).toEqual(['schedule_reduced']);
  });
  it('weakening: mode changes away from always, or a shorter focus session', () => {
    const always = { sets: [set({ id: 'setAAAAAAAAA', mode: 'always' })], rules: [rA] };
    expect(kinds(always, { sets: [{ ...always.sets[0]!, mode: 'schedule', schedules: [win([1], '09:00', '10:00')] }], rules: [rA] })).toContain('mode_relaxed');
    const focus = { sets: [set({ id: 'setAAAAAAAAA', mode: 'focus_session', sessionEndsAt: 10_000_000 })], rules: [rA] };
    expect(kinds(focus, { sets: [{ ...focus.sets[0]!, sessionEndsAt: 5_000_000 }], rules: [rA] })).toEqual(['session_shortened']);
    expect(kinds(focus, { sets: [{ ...focus.sets[0]!, sessionEndsAt: 20_000_000 }], rules: [rA] })).toEqual([]);
  });
  it('weakening: raise allowance, lower cooling-off, lower reason requirement, raise override duration', () => {
    const al = { sets: [set({ id: 'setAAAAAAAAA', mode: 'daily_allowance', dailyAllowanceSec: 600 })], rules: [rA] };
    expect(kinds(al, { sets: [{ ...al.sets[0]!, dailyAllowanceSec: 900 }], rules: [rA] })).toEqual(['allowance_raised']);
    expect(kinds(before, { sets: [{ ...sA, coolingOffSec: 5 }], rules: [rA] })).toEqual(['cooling_off_lowered']);
    expect(kinds(before, { sets: [{ ...sA, minReasonLength: 5 }], rules: [rA] })).toEqual(['reason_relaxed']);
    expect(kinds(before, { sets: [{ ...sA, requireOverrideReason: false }], rules: [rA] })).toEqual(['reason_relaxed']);
    expect(kinds(before, { sets: [{ ...sA, maxOverrideDurationMin: 30 }], rules: [rA] })).toEqual(['override_duration_raised']);
  });
  it('the inverse edits apply instantly', () => {
    const rB: BlockRule = mkRule('x.com', { id: 'ruleBBBBBBBB' });
    expect(classifyEdit(before, { sets: [sA], rules: [rA, rB] }).weakening).toBe(false); // add rule
    expect(classifyEdit({ sets: [sA], rules: [{ ...rA, enabled: false }] }, before).weakening).toBe(false); // enable rule
    expect(classifyEdit({ sets: [{ ...sA, enabled: false }], rules: [rA] }, before).weakening).toBe(false); // enable set
    const wider = { ...sA, schedules: [win([1, 2, 3, 4, 5], '08:00', '18:00')] };
    expect(classifyEdit(before, { sets: [wider], rules: [rA] }).weakening).toBe(false); // more blocked time
    expect(classifyEdit(before, { sets: [{ ...sA, coolingOffSec: 60 }], rules: [rA] }).weakening).toBe(false);
    expect(classifyEdit(before, { sets: [{ ...sA, minReasonLength: 40, maxOverrideDurationMin: 5 }], rules: [rA] }).weakening).toBe(false);
    expect(classifyEdit(before, { sets: [sA, set({ id: 'setBBBBBBBBB' })], rules: [rA] }).weakening).toBe(false); // add set
    expect(classifyEdit(before, { sets: [{ ...sA, name: 'Renamed' }], rules: [rA] }).weakening).toBe(false);
  });
  it('is evaluated by union coverage, not window identity (re-splitting a window is not weakening)', () => {
    const split = { ...sA, schedules: [win([1, 2, 3, 4, 5], '09:00', '12:00'), win([1, 2, 3, 4, 5], '12:00', '17:00')] };
    expect(classifyEdit(before, { sets: [split], rules: [rA] }).weakening).toBe(false);
  });
});
