import { PROTECTED_TARGETS } from '../types.ts';
import { tryUrl } from '../webUrl.ts';
import { pathsOverlap } from '../url/hostGuard.ts';
import { parsePattern } from '../url/parsePattern.ts';
import { candidatesFor, compareSpecificity, type MatchedRule, type Matcher } from './compileMatcher.ts';
import { hostMatches, pathMatches, urlInfo, type ParsedPattern } from './primitives.ts';

export { hostMatches, pathMatches, scopeKey, urlInfo } from './primitives.ts';

export interface OverrideScopeRef {
  readonly scope: string;
  readonly expiresAt: number;
}

export interface EvaluateOptions {
  readonly overrides?: readonly OverrideScopeRef[];
  /** Epoch ms used to decide whether an override is still active. Defaults to 0 when overrides are omitted. */
  readonly now?: number;
}

export type AllowReason = 'invalid_url' | 'unsupported_scheme' | 'protected' | 'no_match' | 'overridden';

export type Decision =
  | { readonly action: 'allow'; readonly reason: AllowReason }
  | {
      readonly action: 'block';
      /** Scope key of the most specific match (what an override would cover). */
      readonly scope: string;
      readonly primary: MatchedRule;
      /** Every matching rule, most specific first. */
      readonly matches: readonly MatchedRule[];
      /** Distinct sets that matched, sorted. */
      readonly setIds: readonly string[];
    };

/** Does `parsed` match this URL? Non-http(s) and invalid URLs never match. */
export function patternMatchesUrl(parsed: ParsedPattern, url: string): boolean {
  const info = urlInfo(url);
  if (!info) return false;
  return hostMatches(parsed, info.host) && pathMatches(parsed.path, info.pathname);
}

function isProtected(host: string, pathname: string): boolean {
  const pn = pathname.toLowerCase();
  return PROTECTED_TARGETS.some((t) => (host === t.host || host.endsWith(`.${t.host}`)) && (t.path === null ? true : pathsOverlap(t.path, pn)));
}

function overrideCovers(scope: string, url: string): boolean {
  const exact = scope.startsWith('=');
  const r = parsePattern(exact ? scope.slice(1) : scope, { exactHost: exact });
  return r.ok && patternMatchesUrl(r.value, url);
}

export function evaluateUrl(matcher: Matcher, url: string, options: EvaluateOptions = {}): Decision {
  const parsedUrl = tryUrl(url);
  if (!parsedUrl) return { action: 'allow', reason: 'invalid_url' };
  const scheme = parsedUrl.protocol;
  const info = urlInfo(url);
  if (!info) return { action: 'allow', reason: scheme === 'http:' || scheme === 'https:' ? 'invalid_url' : 'unsupported_scheme' };
  if (isProtected(info.host, info.pathname)) return { action: 'allow', reason: 'protected' };

  const hits = candidatesFor(matcher, info.host).filter((e) => pathMatches(e.parsed.path, info.pathname));
  if (hits.length === 0) return { action: 'allow', reason: 'no_match' };
  hits.sort(compareSpecificity);

  const now = options.now ?? 0;
  for (const ov of options.overrides ?? []) {
    if (now < ov.expiresAt && overrideCovers(ov.scope, url)) return { action: 'allow', reason: 'overridden' };
  }

  const matches: MatchedRule[] = hits.map((e) => ({ ruleId: e.ruleId, setId: e.setId, pattern: e.pattern, scope: e.scope, matchType: e.matchType }));
  const primary = matches[0] as MatchedRule;
  return { action: 'block', scope: primary.scope, primary, matches, setIds: [...new Set(matches.map((m) => m.setId))].sort() };
}
