import { PSL_EXACT, PSL_EXCEPTION, PSL_WILDCARD } from './psl-guard.generated.ts';

/**
 * True when `host` is itself an ICANN public suffix (com, co.uk, foo.ck via *.ck, ...).
 * Exception rules (!www.ck) win. Unlisted single labels count as suffixes (the PSL default rule).
 */
export function isPublicSuffix(host: string): boolean {
  if (host === '') return true;
  if (PSL_EXCEPTION.has(host)) return false;
  if (PSL_EXACT.has(host)) return true;
  const dot = host.indexOf('.');
  if (dot < 0) return true;
  return PSL_WILDCARD.has(host.slice(dot + 1));
}

/** Path prefixes overlap when either is the whole host (null) or one is a segment-boundary prefix of the other. */
export function pathsOverlap(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return true;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
