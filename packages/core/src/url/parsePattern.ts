import { fail, ok, type PatternSuggestion, type Result } from '../errors.ts';
import { hostMatches, type ParsedPattern } from '../match/primitives.ts';
import { PROTECTED_TARGETS } from '../types.ts';
import { tryUrl } from '../webUrl.ts';
import { isPublicSuffix, pathsOverlap } from './hostGuard.ts';
import { normalizeHost, toUnicodeHost } from './normalize.ts';

export type { ParsedPattern } from '../match/primitives.ts';

export interface ParseOptions {
  /** Match only this exact host (keeps `www.`, no subdomains). IP literals and localhost are always exact. */
  readonly exactHost?: boolean;
}

const NON_HTTP_SCHEME = /^(?:about|chrome|chrome-extension|file|data|blob|javascript|view-source|mailto|ftp|ws|wss|devtools|edge|brave):/i;
const HOST_TEXT_FORBIDDEN = /[\\^$|()[\]{}+<>"'`*]/;
const WILDCARD_REASON =
  'Wildcards are limited to a leading "*." (subdomains of one site) or a trailing ".*" (any ending, such as amazon.*).';

interface ProtectedConflict {
  readonly message: string;
  readonly target: string;
  readonly suggestions: PatternSuggestion[];
}

function protectedConflict(p: ParsedPattern): ProtectedConflict | null {
  for (const t of PROTECTED_TARGETS) {
    if (hostMatches(p, t.host) && pathsOverlap(p.path, t.path)) {
      const where = t.path === null ? t.host : `${t.host}${t.path}`;
      // Offer the exact www. host of an ancestor pattern (google.com -> www.google.com) when it stays clear of every protected target.
      const suggestions: PatternSuggestion[] = [];
      if (p.includeSubdomains && !p.pattern.startsWith('*.') && !p.pattern.includes('*') && p.host !== t.host) {
        const candidate = parsePatternUnguarded(`www.${p.host}${p.path ?? ''}`);
        if (candidate && !PROTECTED_TARGETS.some((x) => hostMatches(candidate, x.host) && pathsOverlap(candidate.path, x.path))) suggestions.push({ pattern: candidate.pattern, exactHost: true });
      } else if (p.pattern.startsWith('*.') && p.host !== t.host) {
        const candidate = parsePatternUnguarded(`www.${p.host}`);
        if (candidate && !PROTECTED_TARGETS.some((x) => hostMatches(candidate, x.host) && pathsOverlap(candidate.path, x.path))) suggestions.push({ pattern: candidate.pattern, exactHost: true });
      }
      return {
        message: `${where} can never be blocked, so this pattern is not allowed.${suggestions.length > 0 ? ` Block ${suggestions.map((s) => s.pattern).join(' or ')} instead.` : ' Use a more specific address instead.'}`,
        target: where,
        suggestions,
      };
    }
  }
  return null;
}

/** Host-only parse without the protected-host check, used to build suggestions. */
function parsePatternUnguarded(text: string): ParsedPattern | null {
  const u = tryUrl(`https://${text}`);
  if (!u) return null;
  const nh = normalizeHost(u.hostname);
  if (!nh.ok) return null;
  const path = u.pathname.toLowerCase().replace(/\/+$/, '') || null;
  const host = nh.value.ascii;
  return { matchType: path !== null ? 'path_prefix' : 'exact_host', pattern: `${host}${path ?? ''}`, host, path, includeSubdomains: false, display: `${toUnicodeHost(host)}${path ?? ''}`, literalHost: false, hints: [] };
}

const refused = (c: ProtectedConflict): Result<never> => fail('PROTECTED_HOST', c.message, { protectedTarget: c.target, suggestions: c.suggestions });

function parseWildcard(raw: string): Result<ParsedPattern> {
  let text = raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (text === '*' || text === '*.*') return fail('UNSUPPORTED_PATTERN', 'That would match every website. Enter a specific site such as reddit.com.');
  if (text.includes('/') || text.includes('?') || text.includes('#') || text.includes('@') || text.includes(':')) {
    return fail('UNSUPPORTED_PATTERN', 'Wildcard patterns cover whole sites. Remove the path, port or credentials.');
  }
  const leading = /^\*\.([^*]+)$/.exec(text);
  const trailing = /^([^*]+)\.\*$/.exec(text);
  if (!leading && !trailing) return fail('UNSUPPORTED_PATTERN', WILDCARD_REASON);
  text = (leading?.[1] ?? trailing?.[1]) as string;
  const nh = normalizeHost(text);
  if (!nh.ok) return nh;
  if (nh.value.kind !== 'domain') return fail('UNSUPPORTED_PATTERN', 'Wildcards work with domain names, not IP addresses. Enter the address without a wildcard.');
  const host = nh.value.ascii;
  const hints: string[] = [];
  if (leading) {
    if (isPublicSuffix(host)) return fail('UNSUPPORTED_PATTERN', `"*.${host}" would cover an entire public suffix such as .${host}. Enter a specific site instead, such as example.${host}.`);
    const pattern = `*.${host}`;
    return ok({ matchType: 'wildcard', pattern, host, path: null, includeSubdomains: true, display: `*.${toUnicodeHost(host)}`, literalHost: false, hints });
  }
  hints.push('matches any ending, so amazon.* also matches amazon.com and amazon.co.uk');
  return ok({ matchType: 'wildcard', pattern: `${host}.*`, host, path: null, includeSubdomains: true, display: `${toUnicodeHost(host)}.*`, literalHost: false, hints });
}

/**
 * Parses what a person types into a rule: a host, a URL, a host with a path, or a wildcard.
 * All user-visible failures are typed (`INVALID_INPUT`, `UNSUPPORTED_PATTERN`, `PROTECTED_HOST`).
 */
export function parsePattern(input: string, opts: ParseOptions = {}): Result<ParsedPattern> {
  const original = input.trim();
  if (original === '') return fail('INVALID_INPUT', 'Enter a website address such as reddit.com.');
  if (NON_HTTP_SCHEME.test(original) || (/^[a-z][a-z0-9+.-]*:\/\//i.test(original) && !/^https?:\/\//i.test(original))) {
    return fail('UNSUPPORTED_PATTERN', 'Locked blocks http and https websites only. Enter a normal website address such as reddit.com.');
  }
  if (original.includes('*')) {
    const r = parseWildcard(original);
    if (!r.ok) return r;
    const conflict = protectedConflict(r.value);
    return conflict ? refused(conflict) : r;
  }

  const hasScheme = /^https?:\/\//i.test(original);
  const afterScheme = hasScheme ? original.replace(/^https?:\/\//i, '') : original;
  const hostText = afterScheme.split(/[/?#]/, 1)[0] ?? '';
  const bareIpv6 = !hasScheme && /^[0-9a-f:]+:[0-9a-f:]*$/i.test(hostText) && hostText.split(':').length > 2;
  if (HOST_TEXT_FORBIDDEN.test(bareIpv6 ? '' : hostText.replace(/^\[[0-9a-f:.]+\]/i, ''))) {
    return fail('UNSUPPORTED_PATTERN', 'Patterns are plain addresses. Regular expressions and special characters are not supported. Enter an address like reddit.com.');
  }

  const u = tryUrl(hasScheme ? original : `https://${bareIpv6 ? `[${afterScheme}]` : afterScheme}`);
  if (!u) return fail('INVALID_INPUT', 'That does not look like a valid website address. Enter something like reddit.com.');
  const hints: string[] = [];
  const rawHost = bareIpv6 ? hostText : (/^(?:[^@]*@)?(.*?)(?::\d+)?$/.exec(hostText)?.[1] ?? '');
  if (/@/.test(hostText)) hints.push('credentials removed');
  if (/:\d+$/.test(hostText.replace(/^[^@]*@/, ''))) hints.push('port removed');
  if (/[A-Z]/.test(rawHost)) hints.push('lowercased');
  if (/\.$/.test(rawHost)) hints.push('trailing dot removed');
  if (u.search !== '') hints.push('query removed');
  if (u.hash !== '') hints.push('fragment removed');

  const nh = normalizeHost(u.hostname);
  if (!nh.ok) return nh;
  let host = nh.value.ascii;
  const literalHost = nh.value.kind !== 'domain';
  const exact = literalHost || opts.exactHost === true;
  if (!exact && host.startsWith('www.') && host.length > 4) {
    host = host.slice(4);
    hints.push('www. removed');
  }
  if (/[^\x00-\x7f]/.test(rawHost)) hints.push(`converted to punycode: ${host}`);

  if (!literalHost) {
    if (!host.includes('.')) {
      return fail('UNSUPPORTED_PATTERN', `"${toUnicodeHost(host)}" is a single name, not a website. Use a full address like example.com.`);
    }
    if (isPublicSuffix(host)) {
      return fail('UNSUPPORTED_PATTERN', `".${toUnicodeHost(host)}" is a public suffix shared by many sites. Enter a specific site such as example.${host}.`);
    }
  }

  let path: string | null = u.pathname.toLowerCase().replace(/\/+$/, '');
  if (path === '') path = null;
  else hints.push('path matches this folder and everything under it');

  const includeSubdomains = !exact;
  const matchType = path !== null ? 'path_prefix' : exact ? 'exact_host' : 'domain';
  const pattern = `${host}${path ?? ''}`;
  const parsed: ParsedPattern = {
    matchType,
    pattern,
    host,
    path,
    includeSubdomains,
    display: `${toUnicodeHost(host)}${path ?? ''}`,
    literalHost,
    hints,
  };
  const conflict = protectedConflict(parsed);
  return conflict ? refused(conflict) : ok(parsed);
}
