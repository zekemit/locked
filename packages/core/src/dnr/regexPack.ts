import type { ParsedPattern } from '../match/primitives.ts';

/** Locked's own caps. Chrome allows 1,000 regex rules. */
export const REGEX_RULE_CAP = 1000;
export const REGEX_WARN_AT = 800;
/** Literal host characters per rule (D14). Chrome's RE2 memory limit bites at about 100. */
export const DEFAULT_LITERAL_BUDGET = 80;
export const MAX_REGEX_SOURCE = 512;

export interface PackEntry {
  readonly host: string;
  readonly path: string | null;
  /** Canonical pattern, only used for reporting which patterns a degrade plan dropped. */
  readonly label?: string;
}

export type RegexKind = 'domain' | 'exact' | 'path' | 'pathExact' | 'wildSub' | 'wildTld';

export const KIND_ORDER: readonly RegexKind[] = ['domain', 'exact', 'path', 'pathExact', 'wildSub', 'wildTld'];

export function kindOf(p: Pick<ParsedPattern, 'matchType' | 'pattern' | 'path' | 'includeSubdomains'>): RegexKind {
  if (p.matchType === 'wildcard') return p.pattern.startsWith('*.') ? 'wildSub' : 'wildTld';
  if (p.path !== null) return p.includeSubdomains ? 'path' : 'pathExact';
  return p.includeSubdomains ? 'domain' : 'exact';
}

export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const entryLength = (e: PackEntry): number => e.host.length + (e.path?.length ?? 0);

/** Greedy packing by literal characters; deterministic (sorted); an oversized single entry gets its own group. */
export function packEntries(entries: readonly PackEntry[], budget = DEFAULT_LITERAL_BUDGET): PackEntry[][] {
  const sorted = [...entries].sort((a, b) => (a.host === b.host ? (a.path ?? '').localeCompare(b.path ?? '') : a.host < b.host ? -1 : 1));
  const groups: PackEntry[][] = [];
  let current: PackEntry[] = [];
  let used = 0;
  for (const e of sorted) {
    const len = entryLength(e);
    if (current.length > 0 && used + len > budget) {
      groups.push(current);
      current = [];
      used = 0;
    }
    current.push(e);
    used += len;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

const START = '^https?://(?:[^/?#@]*@)?';
const END = '(?::\\d+)?(?:[/?#]|$)';
const SUB = '(?:[^/:?#@]*\\.)?';
const DOT = '\\.?';

/**
 * RE2-safe prefix regex of the userinfo-aware form (D15). It matches only a prefix of the canonical URL;
 * `regexSubstitution` then appends the remainder, so the gate hash holds the exact original URL.
 * Refinements over the S-01 probe form, both found by the parity fuzzer: `@` is excluded from host classes
 * and an optional trailing dot is accepted (`https://reddit.com./`).
 */
export function buildRegex(kind: RegexKind, entries: readonly PackEntry[]): string {
  const hosts = entries.map((e) => escapeRegex(e.host));
  switch (kind) {
    case 'domain':
      return `${START}${SUB}(?:${hosts.join('|')})${DOT}${END}`;
    case 'exact':
      return `${START}(?:${hosts.join('|')})${DOT}${END}`;
    case 'path':
    case 'pathExact': {
      const alts = entries.map((e) => `${escapeRegex(e.host)}${DOT}(?::\\d+)?${escapeRegex(e.path ?? '')}`);
      return `${START}${kind === 'path' ? SUB : ''}(?:${alts.join('|')})(?:[/?#]|$)`;
    }
    case 'wildSub':
      return `${START}[^/:?#@]*\\.(?:${hosts.join('|')})${DOT}${END}`;
    case 'wildTld':
      return `${START}${SUB}(?:${hosts.join('|')})\\.[^/:?#@]+${END}`;
  }
}

/** Constructs RE2 does not support, found by inspection. Empty means safe. */
export function lintRe2(source: string): string[] {
  const out: string[] = [];
  if (/\(\?[=!]/.test(source)) out.push('lookahead');
  if (/\(\?<[=!]/.test(source)) out.push('lookbehind');
  if (/(?<!\\)(?:\\\\)*\\(?:[1-9]|k<)/.test(source)) out.push('backreference');
  if (/(?<!\\)(?:[*+?]|\})\+/.test(source)) out.push('possessive quantifier');
  return out;
}
