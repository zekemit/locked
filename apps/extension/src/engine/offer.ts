import { explainPattern, normalizeHost } from '@locked/core';

/**
 * What the popup may offer to block on the current tab. It is decided here, in the worker, so the popup does not
 * carry the public-suffix guard and the URL parser (about 32 KB gzipped) just to pick a caption.
 */
export type Offer =
  | { kind: 'protected'; host: string }
  | { kind: 'unblockable'; host: string; reason: string }
  | { kind: 'ready'; host: string; target: string; exactHost: boolean; caption: 'subdomains' | 'exact' };

/** The host the popup offers to block: `www.` is dropped because people mean the site, not one of its names. */
export const blockTargetOf = (host: string): string => host.replace(/^www\./, '');

/** Pure. `undefined` when the URL is not a web page (the popup shows its own "restricted" state then). */
export function offerFor(tabUrl: string): Offer | undefined {
  let u: URL;
  try {
    u = new URL(tabUrl);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  const host = u.hostname.replace(/\.$/, '');
  const target = blockTargetOf(host);
  const ex = explainPattern(target);
  if (!ex.ok) {
    if (ex.error.code !== 'PROTECTED_HOST') return { kind: 'unblockable', host, reason: ex.error.reason };
    // D20: a protected ancestor (google.com) still lets the person block the one host they are on (www.google.com), exactly.
    return explainPattern(host, { exactHost: true }).ok ? { kind: 'ready', host, target: host, exactHost: true, caption: 'exact' } : { kind: 'protected', host };
  }
  const n = normalizeHost(target);
  const exact = n.ok && n.value.kind !== 'domain';
  return { kind: 'ready', host, target, exactHost: false, caption: exact ? 'exact' : 'subdomains' };
}
