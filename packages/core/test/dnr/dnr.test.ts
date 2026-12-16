import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compileDnrRules, type CompileInput, type DnrRule } from '../../src/dnr/compileDnrRules.ts';
import { diffRules } from '../../src/dnr/diffRules.ts';
import { ALLOW_BAND, REDIRECT_BAND, allocateAllowId } from '../../src/dnr/idBands.ts';
import { lintRe2, packEntries, REGEX_RULE_CAP, REGEX_WARN_AT } from '../../src/dnr/regexPack.ts';
import { compileMatcher } from '../../src/match/compileMatcher.ts';
import { evaluateUrl } from '../../src/match/evaluateUrl.ts';
import { parsePattern } from '../../src/url/parsePattern.ts';
import { createIntlClock } from '../../src/schedule/localClock.ts';
import type { ActiveOverride, BlockRule } from '../../src/types.ts';
import { mkRule, SET_A, SET_B } from '../helpers.ts';
import { mkSet, T } from '../helpers2.ts';

const GATE = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const clock = createIntlClock('UTC');
const NOW = T('2026-06-01T12:00:00Z');

function rule(input: string, setId = SET_A, id?: string): BlockRule {
  const r = parsePattern(input);
  if (!r.ok) throw new Error(`${input}: ${r.error.reason}`);
  return mkRule(r.value.pattern, { setId, matchType: r.value.matchType, includeSubdomains: r.value.includeSubdomains, ...(id ? { id } : {}) });
}
function input(over: Partial<CompileInput> = {}): CompileInput {
  return {
    sets: [mkSet({ id: SET_A, mode: 'always' })],
    rules: [rule('reddit.com'), rule('youtube.com/shorts'), rule('*.example.org'), rule('amazon.*'), rule('127.0.0.1')],
    overrides: [],
    now: NOW,
    clock,
    usedTodaySec: {},
    gateBase: GATE,
    ...over,
  };
}
const redirects = (rules: DnrRule[]) => rules.filter((r) => r.action.type === 'redirect');

describe('U-DNR-01 only active sets compile', () => {
  it('inactive or disabled sets produce zero rules', () => {
    expect(compileDnrRules(input({ sets: [mkSet({ id: SET_A, mode: 'always', enabled: false })] })).rules).toHaveLength(0);
    expect(compileDnrRules(input({ sets: [mkSet({ id: SET_A, mode: 'schedule', schedules: [] })] })).rules).toHaveLength(0);
    expect(compileDnrRules(input({ sets: [mkSet({ id: SET_A, mode: 'focus_session', sessionEndsAt: NOW - 1 })] })).rules).toHaveLength(0);
    expect(compileDnrRules(input({ sets: [mkSet({ id: SET_A, mode: 'daily_allowance', dailyAllowanceSec: 600 })], usedTodaySec: { [SET_A]: 599 } })).rules).toHaveLength(0);
  });
  it('active sets compile; an exhausted allowance set activates', () => {
    expect(compileDnrRules(input()).rules.length).toBeGreaterThan(0);
    expect(compileDnrRules(input({ sets: [mkSet({ id: SET_A, mode: 'daily_allowance', dailyAllowanceSec: 600 })], usedTodaySec: { [SET_A]: 600 } })).rules.length).toBeGreaterThan(0);
  });
  it('rules of inactive sets are skipped while active sets still compile; disabled rules never compile', () => {
    const sets = [mkSet({ id: SET_A, mode: 'always' }), mkSet({ id: SET_B, mode: 'schedule', schedules: [] })];
    const out = compileDnrRules(input({ sets, rules: [rule('a.com', SET_A), rule('b.com', SET_B), { ...rule('c.com', SET_A), enabled: false }] }));
    const joined = redirects(out.rules).map((r) => r.condition.regexFilter).join('\n');
    expect(joined).toContain('a\\.com');
    expect(joined).not.toContain('b\\.com');
    expect(joined).not.toContain('c\\.com');
  });
});

describe('U-DNR-02 ID bands and determinism', () => {
  it('redirect ids sit in 10000-10999, allow ids in 20000-20499, no collisions', () => {
    const ov: ActiveOverride = { id: 'ovrAAAAAAAAA', domain: 'reddit.com', scope: 'reddit.com', ruleId: 'r', setId: SET_A, grantedAt: NOW, expiresAt: NOW + 60_000, dnrAllowRuleId: 20007 };
    const out = compileDnrRules(input({ overrides: [ov] }));
    const ids = out.rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of out.rules) {
      const band = r.action.type === 'redirect' ? REDIRECT_BAND : ALLOW_BAND;
      expect(r.id).toBeGreaterThanOrEqual(band.min);
      expect(r.id).toBeLessThanOrEqual(band.max);
    }
    expect(out.rules.find((r) => r.action.type === 'allow')?.id).toBe(20007);
  });
  it('same input yields byte-identical output and hash, regardless of rule order', () => {
    const a = compileDnrRules(input());
    const b = compileDnrRules(input());
    expect(JSON.stringify(a.rules)).toBe(JSON.stringify(b.rules));
    expect(a.hash).toBe(b.hash);
    const shuffled = compileDnrRules(input({ rules: [...input().rules].reverse() }));
    expect(shuffled.hash).toBe(a.hash);
    expect(JSON.stringify(shuffled.rules)).toBe(JSON.stringify(a.rules));
    const changed = compileDnrRules(input({ rules: [...input().rules, rule('new.com')] }));
    expect(changed.hash).not.toBe(a.hash);
  });
  it('allocateAllowId hands out the lowest free id in the band and null when full', () => {
    expect(allocateAllowId([])).toBe(20000);
    expect(allocateAllowId([20000, 20001, 20003])).toBe(20002);
    expect(allocateAllowId(Array.from({ length: 500 }, (_, i) => 20000 + i))).toBeNull();
    expect(allocateAllowId([1, 10000, 30000])).toBe(20000);
  });
});

describe('U-DNR-03 regex packing within budget', () => {
  const hosts = (n: number, len: number) => Array.from({ length: n }, (_, i) => `${String(i).padStart(len - 4, 'h')}.com`);
  it('packs by literal host characters (<= 80 per rule, D14) and each rule is <= 512 source chars', () => {
    const rules = hosts(200, 21).map((h) => rule(h));
    const out = compileDnrRules(input({ rules }));
    const rs = redirects(out.rules);
    expect(rs.length).toBeGreaterThan(40);
    for (const r of rs) expect((r.condition.regexFilter ?? '').length).toBeLessThanOrEqual(512);
    const packed = packEntries(hosts(200, 21).map((h) => ({ host: h, path: null })), 80);
    for (const g of packed) expect(g.reduce((n, e) => n + e.host.length + (e.path?.length ?? 0), 0)).toBeLessThanOrEqual(80);
    // 21-char hosts: 3 per rule (63) because a 4th would reach 84 > 80
    expect(packed[0]).toHaveLength(3);
    // every host appears exactly once
    expect(packed.flat().map((e) => e.host).sort()).toEqual(hosts(200, 21).sort());
  });
  it('a smaller budget yields more, smaller rules (adapter auto-split input)', () => {
    const e = hosts(40, 21).map((h) => ({ host: h, path: null }));
    expect(packEntries(e, 40).length).toBeGreaterThan(packEntries(e, 80).length);
    const out40 = compileDnrRules(input({ rules: hosts(40, 21).map((h) => rule(h)) }), { literalBudget: 40 });
    const out80 = compileDnrRules(input({ rules: hosts(40, 21).map((h) => rule(h)) }));
    expect(out40.rules.length).toBeGreaterThan(out80.rules.length);
  });
  it('escapes metacharacters and handles punycode hosts, IPv6 and IPv4', () => {
    const out = compileDnrRules(input({ rules: [rule('bücher.de'), rule('a-b.example.co.uk'), rule('127.0.0.1'), rule('[::1]')] }));
    const joined = redirects(out.rules).map((r) => r.condition.regexFilter).join('\n');
    expect(joined).toContain('xn--bcher-kva\\.de');
    expect(joined).toContain('a-b\\.example\\.co\\.uk');
    expect(joined).toContain('127\\.0\\.0\\.1');
    expect(joined).toContain('\\[::1\\]');
    for (const r of redirects(out.rules)) expect(() => new RegExp(r.condition.regexFilter ?? '', 'i')).not.toThrow();
  });
  it('a single host longer than the budget still gets its own rule', () => {
    const long = `${'a'.repeat(60)}.${'b'.repeat(60)}.com`;
    const g = packEntries([{ host: long, path: null }, { host: 'x.com', path: null }], 80);
    expect(g).toHaveLength(2);
  });
});

/** Canonical URL as Chrome hands it to DNR regex matching. */
const canon = (raw: string) => {
  try {
    return new URL(raw).href;
  } catch {
    return null;
  }
};

describe('U-DNR-04 compiled rules agree with evaluateUrl (D15 parity)', () => {
  const ruleInputs = ['reddit.com', 'www.reddit.com|exact', 'old.example.net', 'youtube.com/shorts', 'localhost', '127.0.0.1', '*.example.org', 'amazon.*', 'bücher.de', 'a.b.c.example.io', '[::1]', 'news.ycombinator.com/item'];
  const rules = ruleInputs.map((s) => {
    const [p, mode] = s.split('|') as [string, string | undefined];
    const r = parsePattern(p, { exactHost: mode === 'exact' });
    if (!r.ok) throw new Error(p);
    return mkRule(r.value.pattern, { matchType: r.value.matchType, includeSubdomains: r.value.includeSubdomains });
  });
  const out = compileDnrRules(input({ rules }));
  const regexes = redirects(out.rules).map((r) => new RegExp(r.condition.regexFilter ?? '', 'i'));
  const matcher = compileMatcher(rules);
  const regexBlocks = (raw: string) => {
    const c = canon(raw);
    return c !== null && regexes.some((re) => re.test(c));
  };
  const matcherBlocks = (raw: string) => evaluateUrl(matcher, raw).action === 'block';

  it('named D15 cases: userinfo forms, leading dots, ports, trailing dots', () => {
    const cases: Array<[string, boolean]> = [
      ['http://evil@reddit.com/', true],
      ['https://user:pass@old.reddit.com/path', true],
      ['http://reddit.com@evil.com/', false],
      ['https://reddit.com:8443@evil.com/', false],
      ['https://evil.com@x.reddit.com/a?b#c', true],
      // A leading dot is an empty first label: such a host cannot resolve, so over-blocking it is harmless. Both layers must still agree.
      ['https://.reddit.com/', true],
      ['https://reddit.com./', true],
      ['https://www.reddit.com./', true],
      ['https://reddit.com:8443/x', true],
      ['https://notreddit.com/', false],
      ['https://reddit.com.evil.com/', false],
      ['https://evil.com/?u=https://reddit.com/', false],
      ['https://evil.com/#@reddit.com/', false],
      ['https://amazon.com@evil.org/', false],
      ['https://amazon.de/dp', true],
      ['https://www.amazon.co.uk/', true],
      ['https://a.example.org/', true],
      ['https://example.org/', false],
      ['https://youtube.com/shorts/x', true],
      ['https://youtube.com/shortsx', false],
      ['https://YOUTUBE.com/SHORTS', true],
      ['https://[::1]:3000/', true],
      ['http://127.0.0.1:8080/x', true],
      ['http://127.0.0.10/', false],
      ['https://xn--bcher-kva.de/', true],
      ['https://www.reddit.com/', true],
    ];
    for (const [url, expected] of cases) {
      expect(matcherBlocks(url), `matcher ${url}`).toBe(expected);
      expect(regexBlocks(url), `regex ${url}`).toBe(expected);
    }
  });

  it('100k fuzzed URLs: regex decision equals matcher decision', () => {
    const hosts = ['reddit.com', 'www.reddit.com', 'old.reddit.com', 'notreddit.com', 'reddit.com.evil.com', 'evil.com', 'example.org', 'a.example.org', 'x.y.example.org', 'amazon.com', 'amazon.co.uk', 'www.amazon.de', 'amazonaws.com', 'youtube.com', 'm.youtube.com', 'localhost', 'x.localhost', '127.0.0.1', '127.0.0.10', '[::1]', 'bücher.de', 'shop.bücher.de', 'old.example.net', 'example.net', 'a.b.c.example.io', 'b.c.example.io', 'news.ycombinator.com', 'ycombinator.com', 'reddit.co', 'amazon', 'foo.amazon.evil.com'];
    const userinfo = fc.constantFrom('', '', '', 'evil@', 'user:pass@', 'reddit.com@', 'a.reddit.com@', 'x@y@', '@', ':@', 'amazon.com@');
    const port = fc.constantFrom('', '', '', ':8080', ':443', ':80', ':1');
    const dot = fc.constantFrom('', '', '', '.');
    const path = fc.constantFrom('', '/', '/shorts', '/shorts/', '/shorts/abc', '/shortsx', '/Shorts', '/watch?v=shorts', '/item?id=1', '/item', '/items', '/a/b', '/?x=reddit.com', '/#@reddit.com', '?q=1', '#frag', '/%73horts');
    const scheme = fc.constantFrom('http', 'https', 'https', 'https', 'ftp', 'ws');
    const prefix = fc.constantFrom('', '', '', 'www.', 'a.', 'x.y.', '.', '-');
    const url = fc.tuple(scheme, userinfo, prefix, fc.constantFrom(...hosts), dot, port, path).map(([s, u, pre, h, d, p, pa]) => `${s}://${u}${pre}${h}${d}${p}${pa}`);
    const bad: string[] = [];
    let n = 0;
    fc.assert(
      fc.property(url, (u) => {
        n += 1;
        const c = canon(u);
        if (c === null || !/^https?:/.test(c)) return true; // not a navigable http(s) URL: neither layer applies
        const a = regexBlocks(u);
        const b = matcherBlocks(u);
        if (a !== b) bad.push(`${u} regex=${a} matcher=${b}`);
        return a === b;
      }),
      { seed: 20261216, numRuns: 100_000 },
    );
    expect(n).toBe(100_000);
    expect(bad.slice(0, 10)).toEqual([]);
  });
});

describe('U-DNR-05 allow rule per override', () => {
  const ov = (scope: string, id = 20000): ActiveOverride => ({ id: 'ovrAAAAAAAAA', domain: 'x', scope, ruleId: 'r', setId: SET_A, grantedAt: NOW, expiresAt: NOW + 60_000, dnrAllowRuleId: id });
  it('priority 100, main_frame only, scoped to the override pattern', () => {
    const out = compileDnrRules(input({ overrides: [ov('reddit.com')] }));
    const allow = out.rules.filter((r) => r.action.type === 'allow');
    expect(allow).toHaveLength(1);
    expect(allow[0]).toMatchObject({ id: 20000, priority: 100, action: { type: 'allow' }, condition: { resourceTypes: ['main_frame'], requestDomains: ['reddit.com'] } });
  });
  it('path and exact scopes use a regex that never allows another domain', () => {
    const out = compileDnrRules(input({ overrides: [ov('youtube.com/shorts', 20001), ov('=www.reddit.com', 20002)] }));
    const byId = Object.fromEntries(out.rules.filter((r) => r.action.type === 'allow').map((r) => [r.id, r]));
    const shorts = new RegExp(byId[20001]!.condition.regexFilter ?? '', 'i');
    expect(shorts.test('https://m.youtube.com/shorts/abc')).toBe(true);
    expect(shorts.test('https://youtube.com/watch')).toBe(false);
    expect(shorts.test('https://evil.com/?u=youtube.com/shorts')).toBe(false);
    const exact = new RegExp(byId[20002]!.condition.regexFilter ?? '', 'i');
    expect(exact.test('https://www.reddit.com/r/all')).toBe(true);
    expect(exact.test('https://old.reddit.com/')).toBe(false);
    expect(exact.test('https://reddit.com/')).toBe(false);
  });
  it('expired overrides compile to nothing', () => {
    const out = compileDnrRules(input({ overrides: [{ ...ov('reddit.com'), expiresAt: NOW }] }));
    expect(out.rules.filter((r) => r.action.type === 'allow')).toHaveLength(0);
  });
});

describe('U-DNR-06 priority constants', () => {
  it('allow is 100, redirect is 50, and nothing is at 10', () => {
    const ov: ActiveOverride = { id: 'ovrAAAAAAAAA', domain: 'x', scope: 'reddit.com', ruleId: 'r', setId: SET_A, grantedAt: NOW, expiresAt: NOW + 60_000, dnrAllowRuleId: 20000 };
    const out = compileDnrRules(input({ overrides: [ov] }));
    for (const r of out.rules) expect(r.priority).toBe(r.action.type === 'allow' ? 100 : 50);
    expect(out.rules.some((r) => r.priority === 10)).toBe(false);
  });
});

describe('U-DNR-07 quota guard', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => rule(`site${String(i).padStart(6, '0')}.example${i % 7}.com`));
  it('exports the documented caps', () => {
    expect(REGEX_RULE_CAP).toBe(1000);
    expect(REGEX_WARN_AT).toBe(800);
  });
  it('never emits more than 1,000 regex rules and returns a degrade plan on overflow', () => {
    const out = compileDnrRules(input({ rules: many(6000) }));
    expect(redirects(out.rules).length).toBeLessThanOrEqual(1000);
    expect(out.degrade).not.toBeNull();
    expect(out.degrade?.reason).toBe('regex_quota');
    expect(out.degrade?.droppedPatterns.length).toBeGreaterThan(0);
    expect(out.degrade?.keptPatterns.length).toBeGreaterThan(0);
    expect(out.degrade!.droppedPatterns.length + out.degrade!.keptPatterns.length).toBe(6000);
    expect(out.warnings).toContain('regex_quota_exceeded');
  });
  it('warns at 800 regex rules', () => {
    const out = compileDnrRules(input({ rules: many(2700) })); // 23-char hosts pack 3 per rule: 900 rules
    const n = redirects(out.rules).length;
    expect(n).toBeGreaterThanOrEqual(800);
    expect(n).toBeLessThanOrEqual(1000);
    expect(out.warnings).toContain('regex_quota_near_limit');
    expect(out.degrade).toBeNull();
  });
  it('is quiet for ordinary configs', () => {
    const out = compileDnrRules(input());
    expect(out.warnings).toEqual([]);
    expect(out.degrade).toBeNull();
  });
});

describe('U-DNR-08 diffRules', () => {
  it('a no-op input gives an empty diff', () => {
    const a = compileDnrRules(input()).rules;
    expect(diffRules(a, compileDnrRules(input()).rules)).toEqual({ removeRuleIds: [], addRules: [] });
  });
  it('a single changed rule gives one add and one remove', () => {
    const a = compileDnrRules(input()).rules;
    const b = a.map((r, i) => (i === 0 ? { ...r, condition: { ...r.condition, regexFilter: `${r.condition.regexFilter}x` } } : r));
    const d = diffRules(a, b);
    expect(d.removeRuleIds).toEqual([a[0]!.id]);
    expect(d.addRules).toHaveLength(1);
    expect(d.addRules[0]!.id).toBe(a[0]!.id);
  });
  it('added and removed rules are reported separately and sorted', () => {
    const a = compileDnrRules(input()).rules;
    const extra: DnrRule = { ...a[0]!, id: 10999 };
    expect(diffRules(a, [...a, extra])).toEqual({ removeRuleIds: [], addRules: [extra] });
    expect(diffRules([...a, extra], a)).toEqual({ removeRuleIds: [10999], addRules: [] });
  });
});

describe('U-DNR-09 redirect template', () => {
  it('target is <gateBase>/blocked.html#\\0 with gateBase injected', () => {
    const out = compileDnrRules(input({ gateBase: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' }));
    for (const r of redirects(out.rules)) {
      expect(r.action).toEqual({ type: 'redirect', redirect: { regexSubstitution: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/blocked.html#\\0' } });
    }
  });
  it('the regex is the userinfo-aware prefix form (D15)', () => {
    const out = compileDnrRules(input({ rules: [rule('reddit.com')] }));
    const re = redirects(out.rules)[0]!.condition.regexFilter!;
    expect(re.startsWith('^https?://(?:[^/?#@]*@)?(?:[^/:?#@]*\\.)?(?:reddit\\.com)')).toBe(true);
    expect(re.endsWith('(?::\\d+)?(?:[/?#]|$)')).toBe(true);
    expect(redirects(out.rules)[0]!.condition).toMatchObject({ resourceTypes: ['main_frame'], isUrlFilterCaseSensitive: false });
  });
  it('the gate base is never hardcoded in the compiler source', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../src/dnr/compileDnrRules.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/chrome-extension:\/\//);
  });
});

describe('U-DNR-10 RE2 safety lint', () => {
  it('compiled regexes contain no lookaround or backreferences', () => {
    const out = compileDnrRules(input({ rules: [...input().rules, rule('bücher.de'), rule('a.b.c.example.io')] }));
    for (const r of out.rules) if (r.condition.regexFilter) expect(lintRe2(r.condition.regexFilter), r.condition.regexFilter).toEqual([]);
  });
  it('lintRe2 flags what RE2 does not support', () => {
    expect(lintRe2('(?=a)')).toContain('lookahead');
    expect(lintRe2('(?!a)')).toContain('lookahead');
    expect(lintRe2('(?<=a)b')).toContain('lookbehind');
    expect(lintRe2('(?<!a)b')).toContain('lookbehind');
    expect(lintRe2('(a)\\1')).toContain('backreference');
    expect(lintRe2('(?<n>a)\\k<n>')).toContain('backreference');
    expect(lintRe2('a++')).toContain('possessive quantifier');
    expect(lintRe2('^https?://(?:a|b)$')).toEqual([]);
  });
});
