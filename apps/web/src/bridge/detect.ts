import { canMessage, ping, PROTOCOL } from './client.ts';

/** The six things the hub can know about the extension (C-BRG-01). `checking` is only the first 150 ms. */
export type Detection =
  | { state: 'checking' }
  | { state: 'unsupported' }
  | { state: 'not_installed' }
  | { state: 'outdated' }
  | { state: 'installed'; version: string; incognitoAllowed: boolean };

/** Chrome and other Chromium browsers. Firefox and Safari cannot reach a Chrome extension, so they get their own message. */
export function isChromium(): boolean {
  const brands = (navigator as Navigator & { userAgentData?: { brands: ReadonlyArray<{ brand: string }> } }).userAgentData?.brands;
  if (brands) return brands.some((b) => /chromium/i.test(b.brand));
  return /\b(Chrome|Chromium|CriOS)\//.test(navigator.userAgent) && !/\bFirefox\//.test(navigator.userAgent);
}

export async function detect(): Promise<Detection> {
  if (!isChromium()) return { state: 'unsupported' };
  // On Chrome a web page only gets `chrome.runtime` when an installed extension allows this origin, so its absence means "not installed".
  if (!canMessage()) return { state: 'not_installed' };
  const r = await ping();
  if (r.kind === 'unreachable') return { state: 'not_installed' };
  if (r.kind === 'error') return r.code === 'INVALID_INPUT' ? { state: 'outdated' } : { state: 'not_installed' };
  if (r.data.protocol !== PROTOCOL) return { state: 'outdated' };
  return { state: 'installed', version: r.data.version, incognitoAllowed: r.data.incognitoAllowed };
}
