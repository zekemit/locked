/** The gate page lives at `<gateBase>/blocked.html#<original URL>` (D2). Nothing about the block travels in the query string. */
export const GATE_PAGE = 'blocked.html';

export const gateUrl = (gateBase: string, original: string): string => `${gateBase}/${GATE_PAGE}#${original}`;

export const isGateUrl = (gateBase: string, url: string): boolean => url === `${gateBase}/${GATE_PAGE}` || url.startsWith(`${gateBase}/${GATE_PAGE}#`) || url.startsWith(`${gateBase}/${GATE_PAGE}?`);

/** Every page of this extension is excluded from matching and sweeping (I-NAV-08). */
export const isOwnPage = (gateBase: string, url: string): boolean => url === gateBase || url.startsWith(`${gateBase}/`);

/** Recovers the original URL from a gate URL fragment (the fragment keeps its percent-encoding). */
export function originalFromHash(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  return /^https?:\/\//i.test(raw) ? raw : null;
}
