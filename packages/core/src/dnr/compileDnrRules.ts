import { isSetActiveAt } from '../schedule/isSetActiveAt.ts';
import type { LocalClock } from '../schedule/localClock.ts';
import { parsePattern } from '../url/parsePattern.ts';
import type { ActiveOverride, BlockRule, BlockSet } from '../types.ts';
import { ALLOW_BAND, redirectId } from './idBands.ts';
import { buildRegex, DEFAULT_LITERAL_BUDGET, kindOf, KIND_ORDER, MAX_REGEX_SOURCE, packEntries, REGEX_RULE_CAP, REGEX_WARN_AT, type PackEntry, type RegexKind } from './regexPack.ts';

export const PRIORITY_REDIRECT = 50;
export const PRIORITY_ALLOW = 100;

export interface DnrRule {
  readonly id: number;
  readonly priority: number;
  readonly action: { readonly type: 'redirect'; readonly redirect: { readonly regexSubstitution: string } } | { readonly type: 'allow' };
  readonly condition: {
    readonly regexFilter?: string;
    readonly requestDomains?: readonly string[];
    readonly resourceTypes: readonly ['main_frame'];
    readonly isUrlFilterCaseSensitive?: boolean;
  };
}

export interface CompileInput {
  readonly sets: readonly BlockSet[];
  readonly rules: readonly BlockRule[];
  readonly overrides: readonly ActiveOverride[];
  readonly now: number;
  readonly clock: LocalClock;
  /** Seconds already metered today, by set id (allowance sets only). */
  readonly usedTodaySec: Readonly<Record<string, number>>;
  /** Origin of the extension's own pages (scheme, then the extension id), injected by the adapter. Never hardcoded. */
  readonly gateBase: string;
}

export interface DegradePlan {
  readonly reason: 'regex_quota';
  /** Patterns still enforced by Layer 1. */
  readonly keptPatterns: readonly string[];
  /** Patterns Layer 1 could not fit; Layer 2 (navigation guard and sweep) must cover them. */
  readonly droppedPatterns: readonly string[];
}

export interface CompileOutput {
  readonly rules: DnrRule[];
  readonly hash: string;
  readonly warnings: string[];
  readonly degrade: DegradePlan | null;
  readonly activeSetIds: string[];
}

export interface DnrCompileOptions {
  /** Literal host characters per regex rule. The adapter lowers it when `isRegexSupported` rejects a rule. */
  readonly literalBudget?: number;
}

/** cyrb53: small, fast, deterministic 53-bit string hash. Not cryptographic; used only to skip no-op reconciles. */
export function contentHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

interface Built {
  readonly kind: RegexKind;
  readonly regex: string;
  readonly labels: readonly string[];
}

export function compileDnrRules(input: CompileInput, options: DnrCompileOptions = {}): CompileOutput {
  const budget = options.literalBudget ?? DEFAULT_LITERAL_BUDGET;
  const activeSetIds = input.sets.filter((s) => isSetActiveAt(s, { now: input.now, clock: input.clock, usedTodaySec: input.usedTodaySec[s.id] ?? 0 })).map((s) => s.id).sort();
  const active = new Set(activeSetIds);

  // 1. Group enabled rules of active sets by regex kind (deduplicated).
  const byKind = new Map<RegexKind, Map<string, PackEntry>>();
  for (const rule of input.rules) {
    if (!rule.enabled || !active.has(rule.setId)) continue;
    const r = parsePattern(rule.pattern, { exactHost: !rule.includeSubdomains });
    if (!r.ok) continue;
    const kind = kindOf(r.value);
    const bucket = byKind.get(kind) ?? new Map<string, PackEntry>();
    const key = `${r.value.host}\u0000${r.value.path ?? ''}`;
    if (!bucket.has(key)) bucket.set(key, { host: r.value.host, path: r.value.path, label: r.value.pattern });
    byKind.set(kind, bucket);
  }

  // 2. Pack and build regexes in a fixed order.
  const built: Built[] = [];
  const oversized: string[] = [];
  for (const kind of KIND_ORDER) {
    const bucket = byKind.get(kind);
    if (!bucket) continue;
    for (const group of packEntries([...bucket.values()], budget)) {
      const regex = buildRegex(kind, group);
      if (regex.length > MAX_REGEX_SOURCE) {
        for (const e of group) oversized.push(e.label ?? e.host);
        continue;
      }
      built.push({ kind, regex, labels: group.map((e) => e.label ?? e.host) });
    }
  }
  built.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (a.regex < b.regex ? -1 : a.regex > b.regex ? 1 : 0));

  // 3. Quota guard.
  const warnings: string[] = [];
  let degrade: DegradePlan | null = null;
  let kept = built;
  if (built.length > REGEX_RULE_CAP || oversized.length > 0) {
    kept = built.slice(0, REGEX_RULE_CAP);
    const dropped = [...built.slice(REGEX_RULE_CAP).flatMap((b) => b.labels), ...oversized].sort();
    degrade = { reason: 'regex_quota', keptPatterns: kept.flatMap((b) => b.labels).sort(), droppedPatterns: dropped };
    warnings.push('regex_quota_exceeded');
  } else if (built.length >= REGEX_WARN_AT) {
    warnings.push('regex_quota_near_limit');
  }

  const target = `${input.gateBase}/blocked.html#\\0`;
  const rules: DnrRule[] = kept.map((b, i) => ({
    id: redirectId(i),
    priority: PRIORITY_REDIRECT,
    action: { type: 'redirect', redirect: { regexSubstitution: target } },
    condition: { regexFilter: b.regex, resourceTypes: ['main_frame'], isUrlFilterCaseSensitive: false },
  }));

  // 4. Allow rules for unexpired overrides.
  const allows: DnrRule[] = [];
  for (const o of input.overrides) {
    if (!(input.now < o.expiresAt)) continue;
    if (o.dnrAllowRuleId < ALLOW_BAND.min || o.dnrAllowRuleId > ALLOW_BAND.max) continue;
    const exact = o.scope.startsWith('=');
    const r = parsePattern(exact ? o.scope.slice(1) : o.scope, { exactHost: exact });
    if (!r.ok) continue;
    const p = r.value;
    const kind = kindOf(p);
    if (kind === 'domain') {
      allows.push({ id: o.dnrAllowRuleId, priority: PRIORITY_ALLOW, action: { type: 'allow' }, condition: { requestDomains: [p.host], resourceTypes: ['main_frame'] } });
    } else {
      const regex = buildRegex(kind, [{ host: p.host, path: p.path }]);
      allows.push({ id: o.dnrAllowRuleId, priority: PRIORITY_ALLOW, action: { type: 'allow' }, condition: { regexFilter: regex, resourceTypes: ['main_frame'], isUrlFilterCaseSensitive: false } });
    }
  }
  allows.sort((a, b) => a.id - b.id);

  const all = [...rules, ...allows];
  return { rules: all, hash: contentHash(JSON.stringify(all)), warnings, degrade, activeSetIds };
}
