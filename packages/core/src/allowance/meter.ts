import type { LocalClock } from '../schedule/localClock.ts';

/** A slice never credits more than this, so a dead service worker cannot inflate usage (architecture.md 5.3). */
export const MAX_SLICE_SEC = 120;
const EPS = 1e-6;

export interface MeterTarget {
  readonly tabId: number;
  readonly domain: string;
  /** Every allowance set whose rules cover this domain; each is credited independently. */
  readonly setIds: readonly string[];
  /** A background tab that is playing audio keeps counting while the user is idle. */
  readonly audible: boolean;
}

export type IdleState = 'active' | 'idle' | 'locked';

export interface MeterState {
  readonly target: MeterTarget | null;
  readonly idle: IdleState;
  /** Epoch ms when the current running slice began, or null when not running. */
  readonly startedAt: number | null;
}

export type MeterEvent =
  | { readonly type: 'target'; readonly now: number; readonly target: MeterTarget | null }
  | { readonly type: 'idle'; readonly now: number; readonly state: IdleState }
  | { readonly type: 'tick'; readonly now: number };

export interface Credit {
  readonly setId: string;
  readonly domain: string;
  readonly dateKey: string;
  /** Seconds, millisecond precision. */
  readonly sec: number;
}

export interface MeterStep {
  readonly state: MeterState;
  readonly credits: readonly Credit[];
  /** True when the wall clock moved backwards during a running slice. */
  readonly tamper: boolean;
}

export const initialMeter = (): MeterState => ({ target: null, idle: 'active', startedAt: null });

function shouldRun(target: MeterTarget | null, idle: IdleState): boolean {
  if (target === null) return false;
  if (idle === 'active') return true;
  return idle === 'idle' && target.audible;
}

/** Splits [start, end) at local midnight(s). Slices are at most 120 s so at most one boundary is crossed. */
function splitByDay(clock: LocalClock, start: number, end: number): Array<{ dateKey: string; ms: number }> {
  const a = clock.parts(start).dateKey;
  const b = clock.parts(end).dateKey;
  if (a === b) return [{ dateKey: a, ms: end - start }];
  let lo = start;
  let hi = end;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (clock.parts(mid).dateKey === a) lo = mid;
    else hi = mid;
  }
  return [
    { dateKey: a, ms: hi - start },
    { dateKey: b, ms: end - hi },
  ];
}

function flush(state: MeterState, now: number, clock: LocalClock): { credits: Credit[]; tamper: boolean } {
  if (state.startedAt === null || state.target === null) return { credits: [], tamper: false };
  const gap = now - state.startedAt;
  if (gap < 0) return { credits: [], tamper: true };
  const sliceMs = Math.min(gap, MAX_SLICE_SEC * 1000);
  if (sliceMs === 0) return { credits: [], tamper: false };
  const credits: Credit[] = [];
  for (const part of splitByDay(clock, state.startedAt, state.startedAt + sliceMs)) {
    if (part.ms <= 0) continue;
    for (const setId of state.target.setIds) credits.push({ setId, domain: state.target.domain, dateKey: part.dateKey, sec: part.ms / 1000 });
  }
  return { credits, tamper: false };
}

/** Pure reducer: every event first closes the current slice, then re-evaluates whether a new one starts at `now`. */
export function reduceMeter(state: MeterState, event: MeterEvent, clock: LocalClock): MeterStep {
  const { credits, tamper } = flush(state, event.now, clock);
  const target = event.type === 'target' ? event.target : state.target;
  const idle = event.type === 'idle' ? event.state : state.idle;
  return { state: { target, idle, startedAt: shouldRun(target, idle) ? event.now : null }, credits, tamper };
}

export const remainingSec = (allowanceSec: number, usedSec: number): number => Math.max(0, allowanceSec - usedSec);
export const isExhausted = (allowanceSec: number, usedSec: number): boolean => usedSec + EPS >= allowanceSec;
/** Epoch ms of the exact boundary alarm while metering. */
export const exhaustAt = (now: number, remaining: number): number => now + Math.round(remaining * 1000);

/** `dateKey -> setId -> seconds`. */
export type UsageByDay = Readonly<Record<string, Readonly<Record<string, number>>>>;

export function applyCredits(usage: UsageByDay, credits: readonly Credit[]): UsageByDay {
  const next: Record<string, Record<string, number>> = {};
  for (const [k, v] of Object.entries(usage)) next[k] = { ...v };
  for (const c of credits) {
    const day = (next[c.dateKey] ??= {});
    day[c.setId] = Math.round(((day[c.setId] ?? 0) + c.sec) * 1000) / 1000;
  }
  return next;
}

export const usedOn = (usage: UsageByDay, dateKey: string, setId: string): number => usage[dateKey]?.[setId] ?? 0;
