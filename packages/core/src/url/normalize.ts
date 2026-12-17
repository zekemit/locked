import { fail, ok, type Result } from '../errors.ts';
import { tryUrl } from '../webUrl.ts';

export type HostKind = 'domain' | 'ipv4' | 'ipv6' | 'localhost';

export interface NormalizedHost {
  /** Lowercase ASCII host (punycode for IDN), no trailing dot. IPv6 keeps its brackets. */
  readonly ascii: string;
  readonly kind: HostKind;
}

const LABEL = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/;

/**
 * Normalizes a bare host (no scheme, port or path): lowercases, converts IDN to punycode,
 * drops trailing dots, validates labels and classifies IP literals.
 */
export function normalizeHost(input: string): Result<NormalizedHost> {
  let raw = input.trim();
  while (raw.endsWith('.')) raw = raw.slice(0, -1);
  if (raw === '') return fail('INVALID_INPUT', 'Enter a website address such as reddit.com.');
  if (/[\s/\\?#@%]/.test(raw)) return fail('INVALID_INPUT', 'That does not look like a host name. Enter something like reddit.com.');
  const parsed = tryUrl(`http://${raw}/`);
  if (!parsed) return fail('INVALID_INPUT', 'That does not look like a valid website address. Enter something like reddit.com.');
  let hostname = parsed.hostname;
  while (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
  if (hostname === '') return fail('INVALID_INPUT', 'Enter a website address such as reddit.com.');
  if (hostname.startsWith('[') && hostname.endsWith(']')) return ok({ ascii: hostname, kind: 'ipv6' });
  if (hostname.length > 253) return fail('INVALID_INPUT', 'Host names can be at most 253 characters. Shorten the address.');
  const labels = hostname.split('.');
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || !LABEL.test(label)) {
      return fail('INVALID_INPUT', 'Host names use letters, digits and hyphens between dots, with no empty parts. Check for a stray dot or symbol.');
    }
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return ok({ ascii: hostname, kind: 'ipv4' });
  if (hostname === 'localhost') return ok({ ascii: hostname, kind: 'localhost' });
  return ok({ ascii: hostname, kind: 'domain' });
}

// --- Punycode decode (RFC 3492), used only to show the Unicode form of an IDN host. -----------------

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;

function adapt(delta: number, numPoints: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digitValue(cp: number): number {
  if (cp >= 0x30 && cp <= 0x39) return cp - 0x30 + 26;
  if (cp >= 0x61 && cp <= 0x7a) return cp - 0x61;
  if (cp >= 0x41 && cp <= 0x5a) return cp - 0x41;
  return BASE;
}

function punycodeDecode(input: string): string | null {
  const out: number[] = [];
  const basicEnd = input.lastIndexOf('-');
  for (let j = 0; j < Math.max(basicEnd, 0); j++) out.push(input.charCodeAt(j));
  let n = INITIAL_N;
  let i = 0;
  let bias = INITIAL_BIAS;
  let idx = basicEnd > 0 ? basicEnd + 1 : 0;
  while (idx < input.length) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (idx >= input.length) return null;
      const digit = digitValue(input.charCodeAt(idx++));
      if (digit >= BASE) return null;
      i += digit * w;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < t) break;
      w *= BASE - t;
    }
    const len = out.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    n += Math.floor(i / len);
    i %= len;
    out.splice(i++, 0, n);
  }
  try {
    return String.fromCodePoint(...out);
  } catch {
    return null;
  }
}

/** `xn--bcher-kva.de` -> `bücher.de`. Labels that are not valid punycode are returned unchanged. */
export function toUnicodeHost(ascii: string): string {
  return ascii
    .split('.')
    .map((label) => (label.startsWith('xn--') ? (punycodeDecode(label.slice(4)) ?? label) : label))
    .join('.');
}
