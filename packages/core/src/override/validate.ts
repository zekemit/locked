import { fail, ok, type Result } from '../errors.ts';
import { OVERRIDE_CATEGORIES } from './categories.ts';
import type { ActiveOverride, BlockSet, OverrideCategory, OverrideLog } from '../types.ts';

export const ALLOWED_DURATIONS_MIN = [5, 15, 30] as const;
export const MIN_UNIQUE_CHARS = 6;
export const MIN_WORDS = 3;

const DEFAULT_FRICTION = { coolingOffSec: 10, requireReason: true, minReasonLength: 12, maxDurationMin: 15 } as const;

export interface Friction {
  readonly coolingOffSec: number;
  readonly requireReason: boolean;
  readonly minReasonLength: number;
  readonly maxDurationMin: number;
}

/** The strictest friction among every set that matched (U-OVR-06). */
export function friction(sets: readonly BlockSet[]): Friction {
  if (sets.length === 0) return { ...DEFAULT_FRICTION };
  const requiring = sets.filter((s) => s.requireOverrideReason);
  const lenSource = requiring.length > 0 ? requiring : sets;
  return {
    coolingOffSec: Math.max(...sets.map((s) => s.coolingOffSec)),
    requireReason: requiring.length > 0,
    minReasonLength: Math.max(...lenSource.map((s) => s.minReasonLength)),
    maxDurationMin: Math.min(...sets.map((s) => s.maxOverrideDurationMin)),
  };
}

// --- Cooling-off ----------------------------------------------------------------------------------

export interface Gate {
  readonly startedAt: number;
  /** Informational only. The service worker recomputes it and never trusts a stored or client value. */
  readonly endsAt: number;
}

export type CoolingStatus =
  | { readonly status: 'ready' }
  | { readonly status: 'cooling'; readonly remainingMs: number }
  | { readonly status: 'restart'; readonly gate: Gate };

export const newGate = (now: number, coolingOffSec: number): Gate => ({ startedAt: now, endsAt: now + coolingOffSec * 1000 });

export function checkCooling(gate: Gate, now: number, coolingOffSec: number): CoolingStatus {
  if (now < gate.startedAt) return { status: 'restart', gate: newGate(now, coolingOffSec) };
  const need = coolingOffSec * 1000;
  const elapsed = now - gate.startedAt;
  return elapsed >= need ? { status: 'ready' } : { status: 'cooling', remainingMs: need - elapsed };
}

// --- Field validation -----------------------------------------------------------------------------

type SegmenterCtor = new (locale?: string, options?: { granularity: 'word' | 'grapheme' }) => { segment(input: string): Iterable<{ segment: string; isWordLike?: boolean }> };
const Segmenter = (Intl as unknown as { Segmenter: SegmenterCtor }).Segmenter;
const words = new Segmenter(undefined, { granularity: 'word' });
const graphemes = new Segmenter(undefined, { granularity: 'grapheme' });

export function validateReason(reason: string, minLength: number): Result<string> {
  const text = reason.trim().replace(/\s+/g, ' ');
  const short = (why: string) => fail('REASON_TOO_SHORT', why);
  const length = Array.from(graphemes.segment(text)).length;
  if (length < minLength) return short(`Write at least ${minLength} characters.`);
  let wordCount = 0;
  for (const s of words.segment(text)) if (s.isWordLike) wordCount += 1;
  if (wordCount < MIN_WORDS) return short(`Use at least ${MIN_WORDS} words.`);
  const unique = new Set([...text.toLowerCase()].filter((c) => !/\s/.test(c)));
  if (unique.size < MIN_UNIQUE_CHARS) return short('Say what you need the site for, in a few different words.');
  return ok(text);
}

export function validateDuration(durationMin: number, sets: readonly BlockSet[]): Result<number> {
  if (!(ALLOWED_DURATIONS_MIN as readonly number[]).includes(durationMin)) return fail('DURATION_NOT_ALLOWED', 'Choose 5, 15 or 30 minutes.');
  const max = friction(sets).maxDurationMin;
  if (durationMin > max) return fail('DURATION_NOT_ALLOWED', `This block allows at most ${max} minutes. Choose a shorter time.`);
  return ok(durationMin);
}

export function validateCategory(category: string): Result<OverrideCategory> {
  return (OVERRIDE_CATEGORIES as readonly string[]).includes(category) ? ok(category as OverrideCategory) : fail('INVALID_INPUT', 'Pick one of the listed reasons.');
}

// --- Override lifecycle ---------------------------------------------------------------------------

/** `expiresAt` is exclusive. */
export const isOverrideActive = (o: Pick<ActiveOverride, 'expiresAt'>, now: number): boolean => now < o.expiresAt;

export function pruneOverrides(list: readonly ActiveOverride[], now: number): { active: ActiveOverride[]; expired: ActiveOverride[] } {
  const active: ActiveOverride[] = [];
  const expired: ActiveOverride[] = [];
  for (const o of list) (isOverrideActive(o, now) ? active : expired).push(o);
  return { active, expired };
}

export interface OverrideRequest {
  readonly now: number;
  /** Persisted gate record for this tab and scope. Null when none exists (never a bypass). */
  readonly gate: Gate | null;
  /** Every set that matched the URL. */
  readonly sets: readonly BlockSet[];
  readonly scope: string;
  readonly domain: string;
  readonly ruleId: string;
  readonly setId: string;
  readonly url: string;
  readonly category: string;
  readonly reason: string;
  readonly durationMin: number;
  readonly existing: readonly ActiveOverride[];
  readonly ids: { readonly overrideId: string; readonly logId: string; readonly allowRuleId: number };
  readonly incognito: boolean;
}

export type OverrideOutcome =
  | { readonly kind: 'existing'; readonly override: ActiveOverride }
  | { readonly kind: 'granted'; readonly override: ActiveOverride; readonly log: OverrideLog };

export function requestOverride(req: OverrideRequest): Result<OverrideOutcome> {
  const existing = req.existing.find((o) => o.scope === req.scope && isOverrideActive(o, req.now));
  if (existing) return ok({ kind: 'existing', override: existing });

  const f = friction(req.sets);
  if (req.gate === null) return fail('COOLING_OFF_ACTIVE', 'Wait for the countdown on the block page, then try again.');
  const cooling = checkCooling(req.gate, req.now, f.coolingOffSec);
  if (cooling.status === 'restart') return fail('COOLING_OFF_ACTIVE', 'Your clock moved backwards, so the countdown started over. Wait for it to finish, then try again.');
  if (cooling.status === 'cooling') return fail('COOLING_OFF_ACTIVE', `Wait ${Math.ceil(cooling.remainingMs / 1000)} more seconds.`);

  const category = validateCategory(req.category);
  if (!category.ok) return category;
  let reason = req.reason.trim();
  if (f.requireReason) {
    const r = validateReason(req.reason, f.minReasonLength);
    if (!r.ok) return r;
    reason = r.value;
  }
  const duration = validateDuration(req.durationMin, req.sets);
  if (!duration.ok) return duration;

  const override: ActiveOverride = {
    id: req.ids.overrideId,
    domain: req.domain,
    scope: req.scope,
    ruleId: req.ruleId,
    setId: req.setId,
    grantedAt: req.now,
    expiresAt: req.now + duration.value * 60_000,
    dnrAllowRuleId: req.ids.allowRuleId,
  };
  const log: OverrideLog = {
    id: req.ids.logId,
    timestamp: req.now,
    domain: req.domain,
    attemptedUrl: req.url,
    ruleId: req.ruleId,
    setId: req.setId,
    category: category.value,
    reason,
    durationMin: duration.value,
    coolingOffCompletedSec: Math.floor((req.now - req.gate.startedAt) / 1000),
    incognito: req.incognito,
  };
  return ok({ kind: 'granted', override, log });
}
