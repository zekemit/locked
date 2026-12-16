import { describe, expect, it } from 'vitest';
import { parsePattern } from '../../src/url/parsePattern.ts';
import { isPublicSuffix } from '../../src/url/hostGuard.ts';

function code(input: string, opts?: { exactHost?: boolean }) {
  const r = parsePattern(input, opts);
  return r.ok ? 'OK' : r.error.code;
}

describe('U-URL-04 non-http schemes never match', () => {
  it('evaluate to allow', async () => {
    const { compileMatcher } = await import('../../src/match/compileMatcher.ts');
    const { evaluateUrl } = await import('../../src/match/evaluateUrl.ts');
    const { mkRule } = await import('../helpers.ts');
    const m = compileMatcher([mkRule('example.com'), mkRule('localhost', { matchType: 'exact_host', includeSubdomains: false })]);
    for (const url of [
      'chrome://example.com/',
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/blocked.html',
      'about:blank',
      'file:///example.com/x',
      'view-source:https://example.com/',
      'devtools://devtools/bundled/example.com',
      'data:text/html,example.com',
      'blob:https://example.com/uuid',
      'ftp://example.com/',
      'javascript:alert(1)',
      'not a url',
      '',
    ]) {
      expect(evaluateUrl(m, url).action, url).toBe('allow');
    }
  });
  it('rejects non-http schemes as patterns', () => {
    for (const bad of ['chrome://settings', 'file:///etc/passwd', 'about:blank', 'ftp://example.com']) {
      expect(code(bad), bad).toBe('UNSUPPORTED_PATTERN');
    }
  });
});

describe('U-URL-05 protected hosts', () => {
  it.each([
    'locked.innocloud.net',
    'https://locked.innocloud.net/insights',
    'innocloud.net',
    '*.innocloud.net',
    'chromewebstore.google.com',
    'chrome.google.com/webstore',
    'chrome.google.com/webstore/detail/abc',
    'google.com',
    '*.google.com',
    'google.*',
    'innocloud.net/anything',
  ])('%s -> PROTECTED_HOST', (input) => {
    expect(code(input)).toBe('PROTECTED_HOST');
  });
  it('unrelated siblings and paths stay allowed', () => {
    expect(code('chrome.google.com/search')).toBe('OK');
    expect(code('chrome.google.com/webstoreXYZ')).toBe('OK');
    expect(code('www.google.com/search', { exactHost: true })).toBe('OK');
    // conservative by design: google.com/search would also cover chromewebstore.google.com/search
    expect(code('google.com/search')).toBe('PROTECTED_HOST');
    expect(code('notinnocloud.net')).toBe('OK');
    expect(code('innocloud.net.evil.com')).toBe('OK');
    expect(code('www.google.com', { exactHost: true })).toBe('OK');
  });
  it('error reason explains and is typed', () => {
    const r = parsePattern('innocloud.net');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.reason.length).toBeGreaterThan(10);
  });
});

describe('U-URL-06 public-suffix guard', () => {
  it.each(['com', 'co.uk', '*.com', '*', '*.co.uk', 'org', 'xn--p1ai'])('%s rejected', (input) => {
    expect(code(input)).not.toBe('OK');
  });
  it('example.co.uk accepted; shop.example.co.uk accepted', () => {
    expect(code('example.co.uk')).toBe('OK');
    expect(code('shop.example.co.uk')).toBe('OK');
    expect(code('example.com')).toBe('OK');
  });
  it('isPublicSuffix semantics (wildcard and exception rules)', () => {
    expect(isPublicSuffix('com')).toBe(true);
    expect(isPublicSuffix('co.uk')).toBe(true);
    expect(isPublicSuffix('example.co.uk')).toBe(false);
    expect(isPublicSuffix('foo.ck')).toBe(true); // *.ck
    expect(isPublicSuffix('www.ck')).toBe(false); // !www.ck
    expect(isPublicSuffix('example.com')).toBe(false);
  });
  it('private-section suffixes remain blockable (ICANN only)', () => {
    expect(isPublicSuffix('blogspot.com')).toBe(false);
    expect(code('blogspot.com')).toBe('OK');
  });
  it('single-label hosts other than localhost are rejected', () => {
    expect(code('intranet')).not.toBe('OK');
    expect(code('localhost')).toBe('OK');
  });
});

describe('U-URL-07 wildcard grammar', () => {
  it('accepts *.example.com and amazon.*', () => {
    const a = parsePattern('*.example.com');
    expect(a.ok && a.value).toMatchObject({ matchType: 'wildcard', pattern: '*.example.com', host: 'example.com' });
    const b = parsePattern('amazon.*');
    expect(b.ok && b.value).toMatchObject({ matchType: 'wildcard', pattern: 'amazon.*', host: 'amazon' });
    expect(code('smile.amazon.*')).toBe('OK');
  });
  it.each(['*', '*.*', '*.com', 'goo*gle.com', 'a.*.com', '*.example.*', '**.example.com', 'ex*.com', '*example.com', 'example.com/*', '*.example.com/path', 're(dd)it.com', '[a-z]ed.com', '^reddit.com$', 'reddit.com|x.com', 'reddit.(com|net)', 'a+b.com', 'a\\b.com', 'a{2}.com'])(
    '%s rejected with a reason',
    (input) => {
      const r = parsePattern(input);
      expect(r.ok, input).toBe(false);
      if (!r.ok) {
        expect(['UNSUPPORTED_PATTERN', 'INVALID_INPUT']).toContain(r.error.code);
        expect(r.error.reason.length).toBeGreaterThan(5);
      }
    },
  );
});

describe('D20 protected-host errors carry actionable suggestions', () => {
  const err = (input: string, exactHost = false) => {
    const r = parsePattern(input, { exactHost });
    if (r.ok) throw new Error(`${input} unexpectedly parsed`);
    return r.error;
  };
  it('google.com suggests the exact host www.google.com and names the protected target', () => {
    const e = err('google.com');
    expect(e.code).toBe('PROTECTED_HOST');
    expect(e.protectedTarget).toBe('chromewebstore.google.com');
    expect(e.suggestions).toEqual([{ pattern: 'www.google.com', exactHost: true }]);
    expect(e.reason).toContain('www.google.com');
  });
  it('google.com/search and *.google.com suggest www.google.com variants', () => {
    expect(err('google.com/search').suggestions).toEqual([{ pattern: 'www.google.com/search', exactHost: true }]);
    expect(err('*.google.com').suggestions).toEqual([{ pattern: 'www.google.com', exactHost: true }]);
  });
  it('a suggestion is itself accepted when parsed exactly', () => {
    const s = err('google.com').suggestions?.[0];
    expect(s).toBeDefined();
    const again = parsePattern(s!.pattern, { exactHost: s!.exactHost });
    expect(again.ok).toBe(true);
  });
  it('a protected host itself has no suggestion', () => {
    const e = err('locked.innocloud.net');
    expect(e.suggestions).toEqual([]);
    expect(e.protectedTarget).toBe('locked.innocloud.net');
  });
});
