import { parsePattern } from '../url/parsePattern.ts';
import type { BlockRule } from '../types.ts';
import { hostMatches, scopeKey, type ParsedPattern } from './primitives.ts';

export interface MatchedRule {
  readonly ruleId: string;
  readonly setId: string;
  /** Canonical pattern (display form of the rule). */
  readonly pattern: string;
  /** Scope key used for overrides and allow rules (see `scopeKey`). */
  readonly scope: string;
  readonly matchType: ParsedPattern['matchType'];
}

export interface MatcherEntry extends MatchedRule {
  readonly parsed: ParsedPattern;
}

export interface Matcher {
  /** Entries keyed by pattern host, for suffix lookup. */
  readonly byHost: ReadonlyMap<string, readonly MatcherEntry[]>;
  /** `label.*` entries are scanned (there are few). */
  readonly tld: readonly MatcherEntry[];
  /** Rule ids that could not be parsed or are protected; they never match. */
  readonly skipped: readonly string[];
}

export interface CompileOptions {
  /** Only rules in these sets compile. Omit to include every set. */
  readonly activeSetIds?: ReadonlySet<string>;
}

/** More specific first: longer path, then longer host, then longer pattern, then rule id ascending. */
export function compareSpecificity(a: MatcherEntry, b: MatcherEntry): number {
  const pa = a.parsed.path?.length ?? 0;
  const pb = b.parsed.path?.length ?? 0;
  if (pa !== pb) return pb - pa;
  const ha = a.parsed.host.length + (a.parsed.matchType === 'wildcard' ? 0 : 1);
  const hb = b.parsed.host.length + (b.parsed.matchType === 'wildcard' ? 0 : 1);
  if (ha !== hb) return hb - ha;
  if (a.pattern.length !== b.pattern.length) return b.pattern.length - a.pattern.length;
  return a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0;
}

export function compileMatcher(rules: readonly BlockRule[], options: CompileOptions = {}): Matcher {
  const byHost = new Map<string, MatcherEntry[]>();
  const tld: MatcherEntry[] = [];
  const skipped: string[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (options.activeSetIds && !options.activeSetIds.has(rule.setId)) continue;
    const r = parsePattern(rule.pattern, { exactHost: !rule.includeSubdomains });
    if (!r.ok) {
      skipped.push(rule.id);
      continue;
    }
    const parsed = r.value;
    const entry: MatcherEntry = { ruleId: rule.id, setId: rule.setId, pattern: parsed.pattern, scope: scopeKey(parsed), matchType: parsed.matchType, parsed };
    if (parsed.matchType === 'wildcard' && parsed.pattern.endsWith('.*')) {
      tld.push(entry);
      continue;
    }
    const list = byHost.get(parsed.host);
    if (list) list.push(entry);
    else byHost.set(parsed.host, [entry]);
  }
  return { byHost, tld, skipped: skipped.sort() };
}

/** All entries whose host-level match accepts `host` (path not yet checked). */
export function candidatesFor(m: Matcher, host: string): MatcherEntry[] {
  const out: MatcherEntry[] = [];
  let suffix = host;
  for (;;) {
    const list = m.byHost.get(suffix);
    if (list) for (const e of list) if (hostMatches(e.parsed, host)) out.push(e);
    const dot = suffix.indexOf('.');
    if (dot < 0) break;
    suffix = suffix.slice(dot + 1);
  }
  for (const e of m.tld) if (hostMatches(e.parsed, host)) out.push(e);
  return out;
}
