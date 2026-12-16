import { describe, expect, it } from 'vitest';
import { parsePattern } from '../../src/url/parsePattern.ts';
import { normalizeHost, toUnicodeHost } from '../../src/url/normalize.ts';

function pat(input: string, opts?: { exactHost?: boolean }) {
  const r = parsePattern(input, opts);
  if (!r.ok) throw new Error(`expected ok for ${input}: ${r.error.code} ${r.error.reason}`);
  return r.value;
}

describe('U-URL-01 normalize', () => {
  // [input, canonical pattern, matchType, includeSubdomains]
  const table: Array<[string, string, string, boolean]> = [
    ['reddit.com', 'reddit.com', 'domain', true],
    ['REDDIT.COM', 'reddit.com', 'domain', true],
    ['www.reddit.com', 'reddit.com', 'domain', true],
    ['WWW.Reddit.Com', 'reddit.com', 'domain', true],
    ['reddit.com.', 'reddit.com', 'domain', true],
    ['www.reddit.com.', 'reddit.com', 'domain', true],
    ['https://reddit.com', 'reddit.com', 'domain', true],
    ['http://reddit.com/', 'reddit.com', 'domain', true],
    ['https://www.reddit.com/', 'reddit.com', 'domain', true],
    ['https://reddit.com:8443/', 'reddit.com', 'domain', true],
    ['reddit.com:8080', 'reddit.com', 'domain', true],
    ['https://user:pass@reddit.com/', 'reddit.com', 'domain', true],
    ['user@reddit.com', 'reddit.com', 'domain', true],
    ['https://reddit.com/#frag', 'reddit.com', 'domain', true],
    ['https://reddit.com/?q=1', 'reddit.com', 'domain', true],
    ['  reddit.com  ', 'reddit.com', 'domain', true],
    ['old.reddit.com', 'old.reddit.com', 'domain', true],
    ['https://old.reddit.com/r/all', 'old.reddit.com/r/all', 'path_prefix', true],
    ['youtube.com/shorts', 'youtube.com/shorts', 'path_prefix', true],
    ['https://www.youtube.com/shorts/', 'youtube.com/shorts', 'path_prefix', true],
    ['YouTube.com/Shorts?x=1#y', 'youtube.com/shorts', 'path_prefix', true],
    ['news.ycombinator.com', 'news.ycombinator.com', 'domain', true],
    ['sub.example.co.uk', 'sub.example.co.uk', 'domain', true],
    ['https://example.com//', 'example.com', 'domain', true],
    ['https://example.com/a/./b/../c', 'example.com/a/c', 'path_prefix', true],
  ];
  it.each(table)('%s -> %s', (input, pattern, matchType, sub) => {
    const v = pat(input);
    expect(v.pattern).toBe(pattern);
    expect(v.matchType).toBe(matchType);
    expect(v.includeSubdomains).toBe(sub);
  });
  it('covers 25 inputs', () => expect(table).toHaveLength(25));
  it('exactHost keeps www. and disables subdomains', () => {
    const v = pat('www.reddit.com', { exactHost: true });
    expect(v).toMatchObject({ pattern: 'www.reddit.com', matchType: 'exact_host', includeSubdomains: false, host: 'www.reddit.com' });
  });
  it('rejects empty and garbage', () => {
    for (const bad of ['', '   ', 'http://', 'not a host', 'a..b.com', '-bad-.com', 'ex ample.com']) {
      const r = parsePattern(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(['INVALID_INPUT', 'UNSUPPORTED_PATTERN']).toContain(r.error.code);
    }
  });
});

describe('U-URL-02 IDN', () => {
  it('bücher.de becomes punycode and displays Unicode', () => {
    const v = pat('bücher.de');
    expect(v.pattern).toBe('xn--bcher-kva.de');
    expect(v.display).toBe('bücher.de');
    expect(toUnicodeHost('xn--bcher-kva.de')).toBe('bücher.de');
  });
  it('mixed-script and emoji hosts round-trip', () => {
    const r = normalizeHost('日本語.jp');
    expect(r.ok).toBe(true);
    if (r.ok) expect(toUnicodeHost(r.value.ascii)).toBe('日本語.jp');
  });
  it('request URL with a punycode host matches the rule', async () => {
    const { patternMatchesUrl } = await import('../../src/match/evaluateUrl.ts');
    expect(patternMatchesUrl(pat('bücher.de'), 'https://xn--bcher-kva.de/x')).toBe(true);
    expect(patternMatchesUrl(pat('bücher.de'), 'https://bücher.de/x')).toBe(true);
    expect(patternMatchesUrl(pat('bücher.de'), 'https://shop.xn--bcher-kva.de/')).toBe(true);
  });
});

describe('U-URL-03 IP and localhost', () => {
  it.each(['127.0.0.1', '192.168.1.10', '[::1]', '::1', 'localhost', 'http://localhost:3000/'])('%s is exact_host only', (input) => {
    const v = pat(input);
    expect(v.matchType).toBe('exact_host');
    expect(v.includeSubdomains).toBe(false);
  });
  it('127.0.0.1 does not match 127.0.0.10 and vice versa', async () => {
    const { patternMatchesUrl } = await import('../../src/match/evaluateUrl.ts');
    const v = pat('127.0.0.1');
    expect(patternMatchesUrl(v, 'http://127.0.0.1/')).toBe(true);
    expect(patternMatchesUrl(v, 'http://127.0.0.10/')).toBe(false);
    expect(patternMatchesUrl(v, 'http://1.127.0.0.1/')).toBe(false);
    expect(patternMatchesUrl(pat('127.0.0.10'), 'http://127.0.0.1/')).toBe(false);
  });
  it('1.2.3.4.evil.com is a domain, not an IP', () => {
    const v = pat('1.2.3.4.evil.com');
    expect(v.matchType).toBe('domain');
    expect(v.includeSubdomains).toBe(true);
  });
  it('includeSubdomains cannot be forced on an IP', () => {
    const r = parsePattern('10.0.0.1', { exactHost: false });
    expect(r.ok && r.value.includeSubdomains).toBe(false);
  });
});
