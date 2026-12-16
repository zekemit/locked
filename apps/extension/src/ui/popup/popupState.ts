import { explainPattern, normalizeHost, type ActiveOverride } from '@locked/core';
import type { Snapshot } from '../data.ts';

export type PopupState =
  | { kind: 'loading' }
  /** The tab has no readable URL (the `tabs` permission is omitted on purpose) or is not a web page. */
  | { kind: 'restricted'; why: 'no_url' | 'not_web' | 'own_page' }
  | { kind: 'protected'; host: string }
  | { kind: 'unblockable'; host: string; reason: string }
  | { kind: 'blocked'; host: string }
  | { kind: 'override'; host: string; override: ActiveOverride }
  | { kind: 'ready'; host: string; target: string; exactHost: boolean; caption: 'subdomains' | 'exact' };

/** The host the popup offers to block: `www.` is dropped because people mean the site, not one of its names. */
export const blockTargetOf = (host: string): string => host.replace(/^www\./, '');

/**
 * Pure: the popup's state from the tab URL (undefined when Chrome hides it) and the engine snapshot.
 * `tab.url === undefined` is `restricted`, never a guess.
 */
export function derivePopupState(tabUrl: string | undefined, ownOrigin: string, snap: Snapshot | null): PopupState {
  if (snap === null) return { kind: 'loading' };
  if (tabUrl === undefined || tabUrl === '') return { kind: 'restricted', why: 'no_url' };
  if (tabUrl.startsWith(ownOrigin)) return { kind: 'restricted', why: 'own_page' };
  let u: URL;
  try {
    u = new URL(tabUrl);
  } catch {
    return { kind: 'restricted', why: 'not_web' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { kind: 'restricted', why: 'not_web' };
  const host = u.hostname.replace(/\.$/, '');
  const target = blockTargetOf(host);
  if (snap.tab?.blocked) return { kind: 'blocked', host };
  if (snap.tab && !snap.tab.blocked && snap.tab.reason === 'overridden') {
    const ov = snap.overrides.find((o) => o.domain === host || o.domain === target) ?? snap.overrides[0];
    if (ov) return { kind: 'override', host, override: ov };
  }
  if (snap.tab && !snap.tab.blocked && snap.tab.reason === 'protected') return { kind: 'protected', host };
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
