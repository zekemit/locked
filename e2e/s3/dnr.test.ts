import { describe, expect, it } from 'vitest';
import { until } from '../harness/ext.ts';
import { blockHosts, dnrIds, gateData, gateRe, localGet, mkSet, seedRules, snapshot, tabUrls, withEnv } from './kit.ts';

const requestOverride = (page: import('playwright-core').Page, gateKey: string, durationMin = 5) =>
  page.evaluate((m) => chrome.runtime.sendMessage(m), { t: 'override.request', v: 1, gateKey, category: 'quick_lookup', reason: '', durationMin });

describe('I-DNR-01 end-to-end redirect', () => {
  it('a main-frame navigation to a blocked host lands on blocked.html#<original URL>', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test']);
      const page = await ext.context.newPage();
      const target = sites.url('reddit.test', '/r/rust?q=a%20b&x=1#frag');
      await page.goto(target).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()), { label: 'gate url' });
      expect(page.url()).toBe(`${ext.base}/blocked.html#${target}`);
      await expect(page.locator('[data-testid=original]').textContent()).resolves.toBe(target);
      // An unrelated host is untouched.
      await page.goto(sites.url('other.test', '/ok'));
      expect(page.url()).toBe(sites.url('other.test', '/ok'));
    });
  });
});

describe('I-DNR-02 allow beats redirect', () => {
  it('an override passes the request and removing it re-blocks', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test']);
      const page = await ext.context.newPage();
      const target = sites.url('reddit.test', '/r/rust');
      await page.goto(target).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()));
      const { gateKey } = await gateData(page);
      const granted: any = await requestOverride(page, gateKey);
      expect(granted.ok, JSON.stringify(granted)).toBe(true);
      expect(granted.data.kind).toBe('granted');

      await page.goto(target);
      expect(page.url()).toBe(target);
      expect(await dnrIds(ext)).toContain(20000);

      const snap = await snapshot(ext);
      const revoked = await ext.command({ t: 'override.revoke', v: 1, id: snap.overrides[0].id });
      expect(revoked.ok).toBe(true);
      expect(await dnrIds(ext)).not.toContain(20000);
      await page.goto(target).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()), { label: 're-blocked' });
    });
  });
});

describe('I-DNR-03 regexes are accepted by Chrome', () => {
  it('every compiled regex of a 500-domain fixture passes isRegexSupported with room to spare', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await mkSet(ext);
      const hosts = Array.from({ length: 500 }, (_, i) => `fixture-domain-${String(i).padStart(4, '0')}.test`);
      await seedRules(ext, setId, hosts);
      const report = await ext.evalSw(async () => {
        const rules = await chrome.declarativeNetRequest.getDynamicRules();
        const bad: string[] = [];
        let longest = 0;
        for (const r of rules) {
          const re = r.condition.regexFilter;
          if (!re) continue;
          longest = Math.max(longest, re.length);
          const s = await chrome.declarativeNetRequest.isRegexSupported({ regex: re, isCaseSensitive: false });
          if (!s.isSupported) bad.push(`${r.id}:${s.reason}`);
        }
        return { count: rules.length, bad, longest };
      });
      expect(report.bad).toEqual([]);
      expect(report.longest).toBeLessThanOrEqual(512);
      expect(report.count).toBeLessThan(800);
      expect((await localGet(ext, 'engine:degraded'))['engine:degraded']).toBeUndefined();
    });
  });
});

describe('I-DNR-04 capacity', () => {
  it('1,200 domains stay under 1,000 regex rules (about 400) without degrading', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await mkSet(ext);
      await seedRules(ext, setId, Array.from({ length: 1200 }, (_, i) => `capacity-domain-${String(i).padStart(5, '0')}.test`));
      const n = (await dnrIds(ext)).filter((id) => id >= 10000 && id < 11000).length;
      expect(n).toBeGreaterThan(300);
      expect(n).toBeLessThan(1000);
      expect((await localGet(ext, 'engine:degraded'))['engine:degraded']).toBeUndefined();
    });
  });

  it('a 6,000-domain stress run installs or degrades with a visible flag and never throws', async () => {
    await withEnv(async ({ ext, sites }) => {
      // 4 sets of 1,500 sites: the per-set cap the extension enforces.
      const hosts = Array.from({ length: 6000 }, (_, i) => `stress-domain-${String(i).padStart(5, '0')}.test`);
      for (let s = 0; s < 4; s++) {
        const setId = await mkSet(ext, { name: `Stress ${s}` });
        await seedRules(ext, setId, hosts.slice(s * 1500, (s + 1) * 1500));
      }
      const redirects = (await dnrIds(ext)).filter((id) => id >= 10000 && id < 11000).length;
      expect(redirects).toBeLessThanOrEqual(1000);
      const degraded = (await localGet(ext, 'engine:degraded'))['engine:degraded'];
      if (redirects >= 1000) expect(degraded?.reason).toBe('regex_quota');
      // Whatever Layer 1 could not hold, Layer 2 still enforces: the last host is blocked either way.
      const page = await ext.context.newPage();
      await page.goto(sites.url(hosts[5999] as string)).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()), { label: 'last host blocked' });
    });
  });
});

describe('I-DNR-05 atomic failure', () => {
  it('a poisoned update leaves the previous ruleset intact and raises the degraded banner', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test']);
      const before = await dnrIds(ext);
      expect(before.length).toBeGreaterThan(0);
      const hashBefore = (await localGet(ext, 'engine:dnrHash'))['engine:dnrHash'];

      await ext.evalSw(async () => (globalThis as any).__lockedTest.poisonDnr(true));
      const setId = (await snapshot(ext)).sets[0].id;
      const added = await ext.command({ t: 'rule.add', v: 1, setId, input: 'news.test' });
      expect(added.ok).toBe(true); // the rule is saved; only the DNR mirror failed

      expect(await dnrIds(ext)).toEqual(before);
      const state = await localGet(ext, ['engine:degraded', 'engine:dnrHash']);
      expect(state['engine:degraded'].reason).toBe('dnr_update_failed');
      expect(state['engine:dnrHash']).toBe(hashBefore);

      const popup = await ext.context.newPage();
      await popup.goto(`${ext.base}/popup.html`);
      await expect(popup.locator('[data-testid=degraded-banner]').textContent()).resolves.toContain('dnr_update_failed');

      // Layer 2 covers the rule Layer 1 could not install.
      const tab = await ext.context.newPage();
      await tab.goto(sites.url('news.test')).catch(() => undefined);
      await until(() => gateRe(ext).test(tab.url()), { label: 'layer 2 blocks news.test' });

      // Recovery: the next reconcile installs it and clears the flag.
      await ext.evalSw(async () => { const t = (globalThis as any).__lockedTest; t.poisonDnr(false); await t.engine.reconcile('recover'); });
      expect((await localGet(ext, 'engine:degraded'))['engine:degraded']).toBeUndefined();
      expect((await dnrIds(ext)).length).toBeGreaterThan(0);
      await until(async () => (await popup.locator('[data-testid=degraded-banner]').count()) === 0, { label: 'degraded banner clears in the popup' });
    });
  });
});

describe('I-DNR-07 priority collision', () => {
  it('one allow rule (100) beats two redirect rules (50) on the same URL', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test']);
      await blockHosts(ext, ['reddit.test/r'], { name: 'Second' });
      const redirects = (await dnrIds(ext)).filter((id) => id < 20000);
      expect(redirects.length).toBeGreaterThanOrEqual(2);
      const page = await ext.context.newPage();
      const target = sites.url('reddit.test', '/r/rust');
      await page.goto(target).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()));
      const { gateKey } = await gateData(page);
      const granted: any = await requestOverride(page, gateKey);
      expect(granted.ok, JSON.stringify(granted)).toBe(true);
      await page.goto(target);
      expect(page.url()).toBe(target); // both redirects matched; the allow rule won
      // The override covers only its scope: the rest of the host is still blocked.
      await page.goto(sites.url('reddit.test', '/elsewhere')).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()), { label: 'rest of host still blocked' });
    });
  });
});

describe('I-DNR-08 subresources untouched', () => {
  it('XHR, images and iframes to a blocked host are not redirected', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test']);
      const page = await ext.context.newPage();
      await page.goto(sites.url('subres.test'));
      await page.waitForLoadState('load');
      const frame = page.frames().find((f) => f.url().includes('reddit.test'));
      expect(frame?.url()).toBe(sites.url('reddit.test', '/frame'));
      expect(await page.evaluate(() => (document.getElementById('i') as HTMLImageElement).naturalWidth)).toBe(1);
      const res = await page.evaluate(async (u) => (await fetch(u)).json(), sites.url('reddit.test', '/data.json'));
      expect(res).toEqual({ host: 'reddit.test' });
      expect(page.url()).toBe(sites.url('subres.test'));
      expect((await tabUrls(ext)).some((t) => t.url?.startsWith(`${ext.base}/blocked.html`))).toBe(false);
    });
  });
});
