import type { RuleMatchType } from '../types.ts';
import { tryUrl } from '../webUrl.ts';

/** A pattern after normalization. `pattern` is the canonical stored form. */
export interface ParsedPattern {
  readonly matchType: RuleMatchType;
  /** Canonical ASCII pattern, e.g. `reddit.com`, `youtube.com/shorts`, `*.example.com`, `amazon.*`. */
  readonly pattern: string;
  /** ASCII host without wildcard markers. For `amazon.*` this is `amazon`. */
  readonly host: string;
  /** Lowercase path prefix without trailing slash, or null for the whole host. */
  readonly path: string | null;
  readonly includeSubdomains: boolean;
  /** Pattern with the host shown in Unicode. */
  readonly display: string;
  /** Host is an IPv4/IPv6 literal or localhost (never gets subdomain semantics). */
  readonly literalHost: boolean;
  readonly hints: readonly string[];
}

/** Host-level match: ignores the path. Hosts are lowercase ASCII without trailing dots. */
export function hostMatches(p: Pick<ParsedPattern, 'matchType' | 'host' | 'pattern' | 'includeSubdomains'>, host: string): boolean {
  if (p.matchType === 'wildcard') {
    if (p.pattern.startsWith('*.')) return host.endsWith(`.${p.host}`);
    // `label.*`: the labels appear contiguously and at least one label follows them
    return `.${host}`.includes(`.${p.host}.`);
  }
  if (p.includeSubdomains) return host === p.host || host.endsWith(`.${p.host}`);
  return host === p.host;
}

/** Path-prefix match with a segment boundary, case-insensitive. */
export function pathMatches(prefix: string | null, pathname: string): boolean {
  if (prefix === null) return true;
  const pn = pathname.toLowerCase();
  return pn === prefix || pn.startsWith(`${prefix}/`);
}

/** Canonical scope key: exact-host patterns on ordinary domains are prefixed with `=` so that `www.x.com` stays exact. */
export function scopeKey(p: Pick<ParsedPattern, 'matchType' | 'pattern' | 'includeSubdomains' | 'literalHost'>): string {
  return p.matchType !== 'wildcard' && !p.includeSubdomains && !p.literalHost ? `=${p.pattern}` : p.pattern;
}

export interface UrlInfo {
  readonly host: string;
  readonly pathname: string;
}

/** Extracts the matchable parts of a URL. Returns null for anything that is not a valid http(s) URL. */
export function urlInfo(url: string): UrlInfo | null {
  const u = tryUrl(url);
  if (!u) return null;
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  let host = u.hostname;
  while (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') return null;
  return { host, pathname: u.pathname };
}
