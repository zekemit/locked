import { sampleUrls } from '../url/explain.ts';
import { patternMatchesUrl } from '../match/evaluateUrl.ts';
import { parsePattern, type ParsedPattern } from '../url/parsePattern.ts';
import type { BlockRule, BlockSet, TimeWindow } from '../types.ts';

export interface ConfigSnapshot {
  readonly sets: readonly BlockSet[];
  readonly rules: readonly BlockRule[];
}

export type WeakeningKind =
  | 'rule_removed'
  | 'rule_disabled'
  | 'rule_narrowed'
  | 'set_removed'
  | 'set_disabled'
  | 'schedule_reduced'
  | 'mode_relaxed'
  | 'session_shortened'
  | 'allowance_raised'
  | 'cooling_off_lowered'
  | 'reason_relaxed'
  | 'override_duration_raised';

export interface WeakeningReason {
  readonly kind: WeakeningKind;
  readonly setId?: string;
  readonly ruleId?: string;
}

const WEEK = 7 * 1440;

/** Minutes of the week (Sunday 00:00 = 0) covered by a set of windows. Overnight windows wrap, including Saturday into Sunday. */
function coverage(windows: readonly TimeWindow[]): Uint8Array {
  const bits = new Uint8Array(WEEK);
  const fill = (from: number, to: number) => {
    for (let i = from; i < to; i++) bits[i % WEEK] = 1;
  };
  for (const w of windows) {
    if (w.startMinute === w.endMinute) continue;
    for (const d of w.days) {
      const base = d * 1440;
      if (w.startMinute < w.endMinute) fill(base + w.startMinute, base + w.endMinute);
      else {
        fill(base + w.startMinute, base + 1440);
        fill(base + 1440, base + 1440 + w.endMinute);
      }
    }
  }
  return bits;
}

function parseRule(r: BlockRule): ParsedPattern | null {
  const p = parsePattern(r.pattern, { exactHost: !r.includeSubdomains });
  return p.ok ? p.value : null;
}

/** `a` covers `b` when every representative URL of `b` also matches `a`. */
function covers(a: ParsedPattern, b: ParsedPattern): boolean {
  return sampleUrls(b).matches.every((u) => patternMatchesUrl(a, u));
}

/**
 * Weakening edits (D11): they must pass the cooling-off gate and are journaled.
 * Strengthening edits are never listed here and apply instantly.
 */
export function classifyEdit(before: ConfigSnapshot, after: ConfigSnapshot): { weakening: boolean; reasons: WeakeningReason[] } {
  const reasons: WeakeningReason[] = [];
  const afterSets = new Map(after.sets.map((s) => [s.id, s]));
  const afterRules = new Map(after.rules.map((r) => [r.id, r]));
  const beforeSets = new Map(before.sets.map((s) => [s.id, s]));

  for (const b of before.sets) {
    if (!b.enabled) continue;
    const a = afterSets.get(b.id);
    if (!a) {
      reasons.push({ kind: 'set_removed', setId: b.id });
      continue;
    }
    if (!a.enabled) {
      reasons.push({ kind: 'set_disabled', setId: b.id });
      continue;
    }
    if (a.mode !== b.mode) {
      if (a.mode !== 'always') reasons.push({ kind: 'mode_relaxed', setId: b.id });
    } else if (a.mode === 'schedule') {
      const was = coverage(b.schedules);
      const now = coverage(a.schedules);
      for (let i = 0; i < WEEK; i++) {
        if (was[i] === 1 && now[i] === 0) {
          reasons.push({ kind: 'schedule_reduced', setId: b.id });
          break;
        }
      }
    } else if (a.mode === 'focus_session') {
      if ((a.sessionEndsAt ?? 0) < (b.sessionEndsAt ?? 0)) reasons.push({ kind: 'session_shortened', setId: b.id });
    } else if (a.mode === 'daily_allowance') {
      if ((a.dailyAllowanceSec ?? 0) > (b.dailyAllowanceSec ?? 0)) reasons.push({ kind: 'allowance_raised', setId: b.id });
    }
    if (a.coolingOffSec < b.coolingOffSec) reasons.push({ kind: 'cooling_off_lowered', setId: b.id });
    if ((b.requireOverrideReason && !a.requireOverrideReason) || a.minReasonLength < b.minReasonLength) reasons.push({ kind: 'reason_relaxed', setId: b.id });
    if (a.maxOverrideDurationMin > b.maxOverrideDurationMin) reasons.push({ kind: 'override_duration_raised', setId: b.id });
  }

  for (const b of before.rules) {
    if (!b.enabled) continue;
    const set = beforeSets.get(b.setId);
    if (set && !set.enabled) continue;
    const a = afterRules.get(b.id);
    if (!a) {
      reasons.push({ kind: 'rule_removed', ruleId: b.id, setId: b.setId });
      continue;
    }
    if (!a.enabled) {
      reasons.push({ kind: 'rule_disabled', ruleId: b.id, setId: b.setId });
      continue;
    }
    if (a.pattern !== b.pattern || a.matchType !== b.matchType || a.includeSubdomains !== b.includeSubdomains) {
      const pb = parseRule(b);
      const pa = parseRule(a);
      if (pb && (!pa || !covers(pa, pb))) reasons.push({ kind: 'rule_narrowed', ruleId: b.id, setId: b.setId });
    }
  }
  return { weakening: reasons.length > 0, reasons };
}
