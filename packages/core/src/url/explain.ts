import type { LockedFailure } from '../errors.ts';
import type { ParsedPattern } from '../match/primitives.ts';
import { parsePattern, type ParseOptions } from './parsePattern.ts';

export interface PatternExplanation {
  readonly canonical: string;
  readonly display: string;
  readonly matches: readonly string[];
  readonly nonMatches: readonly string[];
  readonly hints: readonly string[];
}

/** Live preview for the "add rule" field: what a pattern will and will not match. */
export type ExplainResult = ({ readonly ok: true } & PatternExplanation) | { readonly ok: false; readonly error: LockedFailure };

/** Representative URLs that a pattern matches and does not match. Used by previews and the weakening classifier. */
export function sampleUrls(p: ParsedPattern): { matches: string[]; nonMatches: string[] } {
  const matches: string[] = [];
  const nonMatches: string[] = [];
  const h = p.host;
  const first = p.path ?? '/';
  if (p.matchType === 'wildcard' && p.pattern.startsWith('*.')) {
    matches.push(`https://www.${h}/`, `https://a.b.${h}/`);
    nonMatches.push(`https://${h}/`, `https://not${h}/`, `https://${h}.evil.com/`);
  } else if (p.matchType === 'wildcard') {
    matches.push(`https://${h}.com/`, `https://www.${h}.co.uk/`);
    nonMatches.push(`https://${h}/`, `https://${h}aws.com/`);
  } else {
    matches.push(`https://${h}${first}`);
    if (p.includeSubdomains) matches.push(`https://sub.${h}${first}`);
    if (p.path !== null) matches.push(`https://${h}${p.path}/more?x=1`);
    nonMatches.push(`https://not${h}${first}`, `https://${h}.evil.com${first}`);
    if (!p.includeSubdomains && !p.literalHost) nonMatches.push(`https://sub.${h}${first}`);
    if (p.literalHost) nonMatches.push(h.startsWith('[') ? 'https://[::2]/' : `https://${h}0/`);
    if (p.path !== null) nonMatches.push(`https://${h}${p.path}x`, `https://${h}/`);
  }
  return { matches, nonMatches };
}

export function explainPattern(input: string, opts: ParseOptions = {}): ExplainResult {
  const r = parsePattern(input, opts);
  if (!r.ok) return { ok: false, error: r.error };
  const p = r.value;
  const { matches, nonMatches } = sampleUrls(p);
  return { ok: true, canonical: p.pattern, display: p.display, matches, nonMatches, hints: p.hints };
}
