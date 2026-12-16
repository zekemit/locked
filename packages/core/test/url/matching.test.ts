import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { patternMatchesUrl, evaluateUrl } from '../../src/match/evaluateUrl.ts';
import { compileMatcher } from '../../src/match/compileMatcher.ts';
import { parsePattern } from '../../src/url/parsePattern.ts';
import { explainPattern } from '../../src/url/explain.ts';
import { mkRule, SET_A, SET_B } from '../helpers.ts';

function pat(input: string, opts?: { exactHost?: boolean }) {
  const r = parsePattern(input, opts);
  if (!r.ok) throw new Error(`${input}: ${r.error.reason}`);
  return r.value;
}
const rule = (input: string, over = {}) => {
  const p = pat(input);
  return mkRule(p.pattern, { matchType: p.matchType, includeSubdomains: p.includeSubdomains, ...over });
};

describe('U-URL-08 path_prefix boundary', () => {
  const v = pat('youtube.com/shorts');
  it.each([
    ['https://youtube.com/shorts', true],
    ['https://youtube.com/shorts/', true],
    ['https://youtube.com/shorts/abc', true],
    ['https://youtube.com/shorts?x=1', true],
    ['https://youtube.com/shorts#frag', true],
    ['https://www.youtube.com/SHORTS/abc', true],
    ['https://m.youtube.com/shorts/abc', true],
    ['https://youtube.com/shortsfoo', false],
    ['https://youtube.com/shorts-and-more', false],
    ['https://youtube.com/watch?v=shorts', false],
    ['https://youtube.com/', false],
    ['https://youtube.com/a/shorts', false],
    ['https://notyoutube.com/shorts', false],
  ])('%s -> %s', (url, expected) => {
    expect(patternMatchesUrl(v, url)).toBe(expected);
  });
  it('multi-segment prefixes keep the boundary', () => {
    const w = pat('example.com/a/b');
    expect(patternMatchesUrl(w, 'https://example.com/a/b/c')).toBe(true);
    expect(patternMatchesUrl(w, 'https://example.com/a/bc')).toBe(false);
    expect(patternMatchesUrl(w, 'https://example.com/a')).toBe(false);
  });
});

describe('U-URL-09 subdomain semantics', () => {
  const d = pat('reddit.com');
  it.each([
    ['https://reddit.com/', true],
    ['https://www.reddit.com/', true],
    ['https://old.reddit.com/r/x', true],
    ['https://a.b.reddit.com/', true],
    ['https://reddit.com:8443/', true],
    ['https://user@reddit.com/', true],
    ['https://notreddit.com/', false],
    ['https://reddit.com.evil.com/', false],
    ['https://evil.com/reddit.com', false],
    ['https://evil.com/?u=reddit.com', false],
    ['https://reddit.co/', false],
    ['http://reddit.com@evil.com/', false],
    ['https://evil.com#reddit.com', false],
  ])('domain %s -> %s', (url, expected) => {
    expect(patternMatchesUrl(d, url)).toBe(expected);
  });
  it('exact_host www.reddit.com matches neither reddit.com nor old.reddit.com', () => {
    const e = pat('www.reddit.com', { exactHost: true });
    expect(patternMatchesUrl(e, 'https://www.reddit.com/')).toBe(true);
    expect(patternMatchesUrl(e, 'https://reddit.com/')).toBe(false);
    expect(patternMatchesUrl(e, 'https://old.reddit.com/')).toBe(false);
    expect(patternMatchesUrl(e, 'https://x.www.reddit.com/')).toBe(false);
  });
  it('wildcards: *.example.com is subdomains only; amazon.* is any TLD', () => {
    const w = pat('*.example.com');
    expect(patternMatchesUrl(w, 'https://example.com/')).toBe(false);
    expect(patternMatchesUrl(w, 'https://a.example.com/')).toBe(true);
    expect(patternMatchesUrl(w, 'https://a.b.example.com/')).toBe(true);
    expect(patternMatchesUrl(w, 'https://notexample.com/')).toBe(false);
    const t = pat('amazon.*');
    expect(patternMatchesUrl(t, 'https://amazon.com/')).toBe(true);
    expect(patternMatchesUrl(t, 'https://www.amazon.co.uk/')).toBe(true);
    expect(patternMatchesUrl(t, 'https://amazon.de/dp/x')).toBe(true);
    expect(patternMatchesUrl(t, 'https://amazonaws.com/')).toBe(false);
    expect(patternMatchesUrl(t, 'https://amazon/')).toBe(false);
  });
});

describe('U-URL-10 evaluateUrl', () => {
  it('returns every matching rule and the most specific scope', () => {
    const a = rule('youtube.com');
    const b = rule('youtube.com/shorts', { setId: SET_B });
    const m = compileMatcher([a, b]);
    const d = evaluateUrl(m, 'https://www.youtube.com/shorts/xyz');
    expect(d.action).toBe('block');
    if (d.action !== 'block') return;
    expect(d.matches.map((x) => x.ruleId).sort()).toEqual([a.id, b.id].sort());
    expect(d.scope).toBe('youtube.com/shorts');
    expect(d.primary.ruleId).toBe(b.id);
    expect([...d.setIds].sort()).toEqual([SET_A, SET_B].sort());
    const d2 = evaluateUrl(m, 'https://www.youtube.com/watch?v=1');
    expect(d2.action === 'block' && d2.scope).toBe('youtube.com');
  });
  it('ties break by rule id', () => {
    const a = mkRule('reddit.com', { id: 'zzzzzzzzzzzz' });
    const b = mkRule('reddit.com', { id: 'aaaaaaaaaaaa', setId: SET_B });
    const d = evaluateUrl(compileMatcher([a, b]), 'https://reddit.com/');
    expect(d.action === 'block' && d.primary.ruleId).toBe('aaaaaaaaaaaa');
  });
  it('is independent of rule input order', () => {
    const rules = ['a.com', 'a.com/x', 'b.a.com', '*.a.com', 'a.*'].map((p) => rule(p));
    const url = 'https://b.a.com/x/y';
    const base = evaluateUrl(compileMatcher(rules), url);
    for (let i = 0; i < 5; i++) {
      const shuffled = [...rules].sort(() => Math.random() - 0.5);
      expect(JSON.stringify(evaluateUrl(compileMatcher(shuffled), url))).toBe(JSON.stringify(base));
    }
  });
  it('skips disabled rules and inactive sets', () => {
    const r1 = rule('a.com', { enabled: false });
    const r2 = rule('b.com', { setId: SET_B });
    const m = compileMatcher([r1, r2], { activeSetIds: new Set([SET_A]) });
    expect(evaluateUrl(m, 'https://a.com/').action).toBe('allow');
    expect(evaluateUrl(m, 'https://b.com/').action).toBe('allow');
    expect(evaluateUrl(compileMatcher([r2], { activeSetIds: new Set([SET_B]) }), 'https://b.com/').action).toBe('block');
  });
  it('protected hosts always evaluate to allow, even with a rogue stored rule', () => {
    const m = compileMatcher([mkRule('innocloud.net'), mkRule('chromewebstore.google.com')]);
    expect(evaluateUrl(m, 'https://locked.innocloud.net/').action).toBe('allow');
    expect(evaluateUrl(m, 'https://chromewebstore.google.com/detail/x').action).toBe('allow');
  });
  it('an unexpired override whose scope covers the URL allows it; expiry is exclusive', () => {
    const m = compileMatcher([rule('reddit.com')]);
    const ov = [{ scope: 'reddit.com', expiresAt: 1000 }];
    expect(evaluateUrl(m, 'https://old.reddit.com/', { overrides: ov, now: 999 })).toMatchObject({ action: 'allow', reason: 'overridden' });
    expect(evaluateUrl(m, 'https://old.reddit.com/', { overrides: ov, now: 1000 }).action).toBe('block');
    expect(evaluateUrl(m, 'https://other.com/', { overrides: ov, now: 0 }).action).toBe('allow');
  });
  it('a path-scoped override does not cover sibling paths', () => {
    const m = compileMatcher([rule('youtube.com'), rule('youtube.com/shorts')]);
    const ov = [{ scope: 'youtube.com/shorts', expiresAt: 10 }];
    expect(evaluateUrl(m, 'https://youtube.com/shorts/1', { overrides: ov, now: 1 }).action).toBe('allow');
    expect(evaluateUrl(m, 'https://youtube.com/watch', { overrides: ov, now: 1 }).action).toBe('block');
  });
});

describe('U-URL-11 property: domain match equals suffix-with-dot semantics', () => {
  const label = fc.stringMatching(/^[a-z0-9]([a-z0-9-]{0,6}[a-z0-9])?$/);
  const host = fc.array(label, { minLength: 1, maxLength: 5 }).map((l) => l.join('.'));
  const domain = fc.array(label, { minLength: 2, maxLength: 3 }).map((l) => l.join('.')).filter((d) => !d.endsWith('.ck'));
  const run = (seed: number) =>
    fc.assert(
      fc.property(host, domain, (h, d) => {
        const r = parsePattern(d);
        if (!r.ok) return true; // guards (public suffix / protected / single label) may reject; not part of this property
        if (r.value.matchType !== 'domain') return true;
        const expected = h === r.value.host || h.endsWith('.' + r.value.host);
        return patternMatchesUrl(r.value, `https://${h}/`) === expected;
      }),
      { seed, numRuns: 10_000 },
    );
  it('fixed seed', () => run(20261216));
  it.each([[Date.now()], [(Date.now() * 7) % 2147483647], [(Date.now() * 13) % 2147483647]])('random seed %i', (seed) => run(seed));
  it('hosts that are generated from the domain always match', () => {
    fc.assert(
      fc.property(domain, fc.array(label, { maxLength: 3 }), (d, subs) => {
        const r = parsePattern(d);
        if (!r.ok || r.value.matchType !== 'domain') return true;
        return patternMatchesUrl(r.value, `https://${[...subs, r.value.host].join('.')}/`);
      }),
      { seed: 7, numRuns: 3000 },
    );
  });
});

describe('U-URL-12 explainPattern', () => {
  const inputs = [
    'reddit.com',
    'www.reddit.com',
    'https://www.reddit.com:8080/',
    'youtube.com/shorts',
    'old.reddit.com',
    '*.example.com',
    'amazon.*',
    'bücher.de',
    '127.0.0.1',
    'localhost:3000',
    'EXAMPLE.COM.',
    'user@news.example.org',
  ];
  it('returns matches, non-matches and hints for 12 patterns', () => {
    expect(inputs).toHaveLength(12);
    for (const input of inputs) {
      const e = explainPattern(input);
      expect(e.ok, input).toBe(true);
      if (!e.ok) continue;
      expect(e.matches.length, input).toBeGreaterThan(0);
      expect(e.nonMatches.length, input).toBeGreaterThan(0);
      // The preview is self-consistent: every listed match matches, every non-match does not.
      const p = pat(input);
      for (const m of e.matches) expect(patternMatchesUrl(p, m), `${input} should match ${m}`).toBe(true);
      for (const n of e.nonMatches) expect(patternMatchesUrl(p, n), `${input} should not match ${n}`).toBe(false);
    }
  });
  it('emits normalization hints', () => {
    const e = explainPattern('https://www.Reddit.com:8080/');
    expect(e.ok && e.hints).toEqual(expect.arrayContaining(['www. removed', 'port removed']));
    const f = explainPattern('EXAMPLE.COM.');
    expect(f.ok && f.hints).toEqual(expect.arrayContaining(['lowercased', 'trailing dot removed']));
    const g = explainPattern('bücher.de');
    expect(g.ok && g.hints).toEqual(expect.arrayContaining(['converted to punycode: xn--bcher-kva.de']));
  });
  it('invalid input returns the typed failure', () => {
    const e = explainPattern('innocloud.net');
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.error.code).toBe('PROTECTED_HOST');
  });
});
