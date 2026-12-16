import { LockedError } from '../errors.ts';
import { nextLocalMidnight, type LocalClock } from '../schedule/localClock.ts';
import { nextTransition } from '../schedule/nextTransition.ts';
import type { ActiveOverride, BlockSet } from '../types.ts';
import { ALARM_SCHED_NEXT, ALARM_SCHED_TICK, ALARM_STATS_ROLLUP, alwAlarm, focusAlarm, ovrAlarm } from './names.ts';

export const MIN_LEAD_MS = 1000;
export const MIN_PERIOD_MIN = 0.5;
export const TICK_PERIOD_MIN = 1;
/** An existing one-shot within this distance of the desired time is left alone. */
export const TIME_TOLERANCE_MS = 1000;

export interface AlarmSpec {
  readonly name: string;
  /** Epoch ms of the first (or only) firing. */
  readonly when?: number;
  readonly periodInMinutes?: number;
}

export interface ExistingAlarm {
  readonly name: string;
  readonly scheduledTime: number;
  readonly periodInMinutes?: number;
}

export interface PlanInput {
  readonly now: number;
  readonly clock: LocalClock;
  readonly sets: readonly BlockSet[];
  readonly overrides: readonly ActiveOverride[];
  /** Allowance sets that are being metered right now, with their remaining seconds. */
  readonly metering: ReadonlyArray<{ readonly setId: string; readonly remainingSec: number }>;
  readonly existing: readonly ExistingAlarm[];
}

export interface AlarmPlan {
  readonly desired: AlarmSpec[];
  readonly create: AlarmSpec[];
  readonly clear: string[];
}

export const clampWhen = (when: number, now: number): number => Math.max(when, now + MIN_LEAD_MS);
export const clampPeriod = (period: number): number => Math.max(period, MIN_PERIOD_MIN);

function safe(build: () => string): string | null {
  try {
    return build();
  } catch (e) {
    if (e instanceof LockedError) return null;
    throw e;
  }
}

/** Alarms are always re-derived from state, never trusted to have survived (architecture.md section 6). */
export function planAlarms(input: PlanInput): AlarmPlan {
  const { now } = input;
  const desired: AlarmSpec[] = [
    { name: ALARM_SCHED_TICK, periodInMinutes: clampPeriod(TICK_PERIOD_MIN), when: clampWhen(now + TICK_PERIOD_MIN * 60_000, now) },
    { name: ALARM_STATS_ROLLUP, when: clampWhen(nextLocalMidnight(input.clock, now), now) },
  ];

  const next = nextTransition(input.sets, input.clock, now);
  if (next !== null) desired.push({ name: ALARM_SCHED_NEXT, when: clampWhen(next, now) });

  for (const o of input.overrides) {
    if (!(o.expiresAt > now)) continue;
    const name = safe(() => ovrAlarm(o.id));
    if (name) desired.push({ name, when: clampWhen(o.expiresAt, now) });
  }
  for (const s of input.sets) {
    if (s.enabled && s.mode === 'focus_session' && s.sessionEndsAt !== undefined && s.sessionEndsAt > now) {
      const name = safe(() => focusAlarm(s.id));
      if (name) desired.push({ name, when: clampWhen(s.sessionEndsAt, now) });
    }
  }
  for (const m of input.metering) {
    const name = safe(() => alwAlarm(m.setId));
    if (name) desired.push({ name, when: clampWhen(now + Math.round(m.remainingSec * 1000), now) });
  }
  desired.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const existing = new Map(input.existing.map((a) => [a.name, a]));
  const create: AlarmSpec[] = [];
  for (const want of desired) {
    const have = existing.get(want.name);
    if (!have) {
      create.push(want);
      continue;
    }
    const periodOk = have.periodInMinutes === want.periodInMinutes;
    const timeOk = want.periodInMinutes !== undefined || (want.when !== undefined && Math.abs(have.scheduledTime - want.when) <= TIME_TOLERANCE_MS);
    if (!periodOk || !timeOk) create.push(want);
  }
  const wanted = new Set(desired.map((d) => d.name));
  const clear = input.existing.map((a) => a.name).filter((n) => !wanted.has(n)).sort();
  return { desired, create, clear };
}
