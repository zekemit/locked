import type { DnrRule } from './compileDnrRules.ts';

export interface RuleDiff {
  readonly removeRuleIds: number[];
  readonly addRules: DnrRule[];
}

/** One `updateDynamicRules` call: remove ids that disappeared or changed, add rules that are new or changed. */
export function diffRules(prev: readonly DnrRule[], next: readonly DnrRule[]): RuleDiff {
  const before = new Map(prev.map((r) => [r.id, JSON.stringify(r)]));
  const after = new Map(next.map((r) => [r.id, JSON.stringify(r)]));
  const removeRuleIds: number[] = [];
  for (const [id, json] of before) if (after.get(id) !== json) removeRuleIds.push(id);
  const addRules = next.filter((r) => before.get(r.id) !== after.get(r.id));
  return { removeRuleIds: removeRuleIds.sort((a, b) => a - b), addRules: addRules.sort((a, b) => a.id - b.id) };
}
