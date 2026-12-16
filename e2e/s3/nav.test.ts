import { describe, expect, it } from 'vitest';
import type { Dialog } from 'playwright-core';
import { sleep, until } from '../harness/ext.ts';
import { addRule, alarmNames, blockHosts, gateData, gateRe, mkSet, snapshot, tabUrls, withEnv } from './kit.ts';

const overrideMsg = (gateKey: string, durationMin = 5) => ({ t: 'override.request', v: 1, gateKey, category: 'quick_lookup', reason: '', durationMin });
const send = (page: import('playwright-core').Page, msg: unknown) => page.evaluate((m) => chrome.runtime.sendMessage(m), msg) as Promise<any>;

describe('I-NAV-01 SPA pushState into a blocked path', () => {
  it('lands on the gate within 500 ms of history.pushState', async () => {
    await withEnv(async ({ ext, sites }) => {
      const setId = await mkSet(ext);
      await addRule(ext, setId, 'app.test/shorts');
      const page = await ext.context.newPage();
      await page.goto(sites.url('app.test', '/home'));
      expect(page.url()).toBe(sites.url('app.test', '/home')); // the rest of the site is open
      const t0 = Date.now();
      await page.evaluate(() => (window as any).go('/shorts/abc'));
      await until(() => gateRe(ext).test(page.url()), { timeout: 500, every: 20, label: 'gate within 500 ms' });
      expect(Date.now() - t0).toBeLessThanOrEqual(500);
      expect(page.url()).toBe(`${ext.base}/blocked.html#${sites.url('app.test', '/shorts/abc')}`);
    });
  });
});

describe('I-NAV-02 bfcache restore of a blocked page', () => {
  it('back navigation to a page that became blocked is redirected from onCommitted', async () => {
    await withEnv(
      async ({ ext, sites }) => {
        const page = await ext.context.newPage();
        await page.addInitScript(() => addEventListener('pageshow', (e) => { sessionStorage.setItem('ps', (sessionStorage.getItem('ps') ?? '') + (e.persisted ? 'P' : 'n')); }));
        const target = sites.url('reddit.test', '/r/rust');
        await page.goto(target);
        await page.goto(sites.url('other.test'));
        // Control: with nothing blocked, going back restores the page from the back/forward cache.
        // Playwright's goBack waits on a load event a bfcache restore never fires, so drive history from the page.
        const back = async (to: string) => { void page.evaluate(() => history.back()).catch(() => undefined); await until(() => page.url() === to || gateRe(ext).test(page.url()), { timeout: 8000, label: `back to ${to}` }); };
        await back(target);
        expect(page.url()).toBe(target);
        expect(await page.evaluate(() => sessionStorage.getItem('ps'))).toContain('P');
        void page.evaluate(() => history.forward()).catch(() => undefined);
        await until(() => page.url() === sites.url('other.test'), { label: 'forward' });
        // Now block the site and go back to the cached page.
        await blockHosts(ext, ['reddit.test']);
        await back(target);
        await until(() => gateRe(ext).test(page.url()), { timeout: 5000, label: 'bfcache restore redirected' });
        expect(page.url()).toBe(`${ext.base}/blocked.html#${target}`);
      },
      { bfcache: true },
    );
  });
});

describe('I-NAV-03 navigation served entirely by a page service worker', () => {
  it('Layer 2 redirects when declarativeNetRequest never sees the request', async () => {
    await withEnv(
      async ({ ext, sites }) => {
        const page = await ext.context.newPage();
        await page.goto(sites.url('pwa.test', '/'));
        await until(async () => (await page.title()) === 'PWA READY', { timeout: 10000, label: 'page service worker active' });
        // Control: the shell is answered by the page's service worker, not the network.
        await page.goto(sites.url('pwa.test', '/shell'));
        expect(await page.title()).toBe('PWA SHELL');
        expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).workerStart > 0)).toBe(true);
        await page.goto(sites.url('pwa.test', '/'));
        await until(async () => (await page.title()) === 'PWA READY');

        // Make declarativeNetRequest unable to hold any rule, then block the path: only Layer 2 is left.
        await ext.evalSw(async () => (globalThis as any).__lockedTest.poisonDnr(true));
        const setId = await mkSet(ext);
        const r = await ext.command({ t: 'rule.add', v: 1, setId, input: 'pwa.test/shell' });
        expect(r.ok).toBe(true);
        expect((await ext.evalSw(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length))).toBe(0);
        await page.evaluate(() => { location.href = '/shell'; });
        await until(() => gateRe(ext).test(page.url()), { timeout: 5000, label: 'service-worker-served navigation redirected' });
        expect(page.url()).toBe(`${ext.base}/blocked.html#${sites.url('pwa.test', '/shell')}`);
      },
      { secureOrigins: [] },
    );
  });
});

describe('I-NAV-04 sweep on schedule start', () => {
  it('matching tabs in two windows and an allowed incognito window are redirected; the rest and chrome:// are untouched', async () => {
    await withEnv(async ({ ext, sites }) => {
      await ext.allowIncognito();
      const day = Date.UTC(2026, 11, 16, 0, 0); // a Wednesday; the window covers every weekday anyway
      await ext.evalSw(async (d: number) => {
        const t = (globalThis as any).__lockedTest;
        t.setTimeZone('UTC');
        t.setOffset(d + (8 * 60 + 59) * 60_000 - Date.now());
      }, day);
      const setId = await mkSet(ext, { mode: 'schedule', schedules: [{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: 540, endMinute: 1020 }] });
      await addRule(ext, setId, 'reddit.test');
      await addRule(ext, setId, 'news.test');
      expect((await alarmNames(ext)).includes('sched:next')).toBe(true);

      const w1a = await ext.context.newPage();
      await w1a.goto(sites.url('reddit.test', '/one'));
      const w1b = await ext.context.newPage();
      await w1b.goto(sites.url('other.test', '/two'));
      const chromePage = await ext.context.newPage();
      await chromePage.goto('chrome://version');
      const urls = {
        w2news: sites.url('news.test', '/three'),
        w2other: sites.url('linker.test', '/four'),
        incog: sites.url('reddit.test', '/five'),
      };
      await ext.evalSw(async (u: typeof urls) => {
        await chrome.windows.create({ url: [u.w2news, u.w2other] });
        await chrome.windows.create({ url: u.incog, incognito: true });
      }, urls);
      await until(async () => (await tabUrls(ext)).filter((t) => t.url?.includes('.test:')).length >= 5, { timeout: 10000, label: 'all tabs loaded' });
      const before = await tabUrls(ext);
      expect(before.some((t) => t.url?.startsWith(`${ext.base}/blocked.html`))).toBe(false); // nothing blocked yet: the window starts at 09:00
      expect(new Set(before.map((t) => t.windowId)).size).toBeGreaterThanOrEqual(3);
      expect(before.some((t) => t.incognito)).toBe(true);

      // 09:01: the scheduled alarm fires.
      await ext.evalSw(async (d: number) => {
        const t = (globalThis as any).__lockedTest;
        t.setOffset(d + (9 * 60 + 1) * 60_000 - Date.now());
        await t.engine.alarm('sched:next');
      }, day);
      const gated = (h: string) => (u: { url?: string | undefined }) => u.url?.startsWith(`${ext.base}/blocked.html#`) === true && u.url.includes(h);
      await until(async () => {
        const now = await tabUrls(ext);
        return now.filter((t) => t.url?.startsWith(`${ext.base}/blocked.html#`)).length === 3;
      }, { timeout: 8000, label: 'three matching tabs redirected' });
      const after = await tabUrls(ext);
      expect(after.filter(gated('reddit.test')).length).toBe(2); // normal window + incognito
      expect(after.filter(gated('news.test')).length).toBe(1);
      expect(after.some((t) => t.incognito && gated('reddit.test')(t))).toBe(true);
      const untouched = after.filter((t) => !t.url?.startsWith(`${ext.base}/blocked.html#`)).map((t) => t.url);
      expect(untouched).toEqual(expect.arrayContaining([sites.url('other.test', '/two'), sites.url('linker.test', '/four')]));
      // Without the `tabs` permission the worker sees no URL for chrome:// tabs (undefined), so it cannot match and never touches them.
      expect(after.some((t) => t.url === undefined)).toBe(true);
      expect(chromePage.url()).toMatch(/^chrome:\/\/version/);
    });
  });
});

describe('I-NAV-05 sweep on override expiry', () => {
  it('a tab left open on the overridden site goes to the gate at expiry', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test']);
      const page = await ext.context.newPage();
      const target = sites.url('reddit.test', '/r/rust');
      await page.goto(target).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()));
      const { gateKey } = await gateData(page);
      expect((await send(page, overrideMsg(gateKey, 5))).ok).toBe(true);
      await page.goto(target);
      expect(page.url()).toBe(target);
      const id = (await snapshot(ext)).overrides[0].id as string;
      await sleep(500);
      expect(page.url()).toBe(target); // still open, still allowed
      await ext.evalSw(async (a: string) => { const t = (globalThis as any).__lockedTest; t.advance(5 * 60_000 + 1000); await t.engine.alarm(`ovr:${a}`); }, id);
      await until(() => gateRe(ext).test(page.url()), { timeout: 5000, label: 'tab swept at expiry' });
      expect(page.url()).toBe(`${ext.base}/blocked.html#${target}`);
    });
  });
});

describe('I-NAV-06 beforeunload page cancels the redirect', () => {
  it('the next sched:tick retries, so the page is not unblocked beyond one tick', async () => {
    await withEnv(async ({ ext, sites }) => {
      const page = await ext.context.newPage();
      const target = sites.url('unload.test', '/');
      await page.goto(target);
      await page.click('#x'); // beforeunload only fires on a page the user has interacted with
      const answers: Array<'dismiss' | 'accept'> = ['dismiss'];
      const seen: string[] = [];
      page.on('dialog', (d: Dialog) => {
        seen.push(d.type());
        const a = answers.shift() ?? 'accept';
        void (a === 'dismiss' ? d.dismiss() : d.accept());
      });
      await blockHosts(ext, ['unload.test']);
      await until(() => seen.length >= 1, { timeout: 5000, label: 'first sweep asked the page to unload' });
      await sleep(500);
      expect(seen[0]).toBe('beforeunload');
      expect(page.url()).toBe(target); // the page said no
      // One tick later the engine tries again, and this time the dialog is accepted.
      await ext.evalSw(async () => (globalThis as any).__lockedTest.engine.alarm('sched:tick'));
      await until(() => gateRe(ext).test(page.url()), { timeout: 5000, label: 'retried on the next tick' });
      expect(seen.length).toBeGreaterThanOrEqual(2);
    });
  });
});

describe('I-NAV-08 the gate URL never matches any rule', () => {
  it('blocked.html and the extension origin are excluded from the matcher and sweeps', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test', 'example.com']);
      const gate = await ext.context.newPage();
      await gate.goto(`${ext.base}/blocked.html#${sites.url('reddit.test', '/x')}`);
      const options = await ext.context.newPage();
      await options.goto(`${ext.base}/options.html#reddit.test`);
      const gateUrl = gate.url();
      const optionsUrl = options.url();
      const swept = await ext.evalSw(async () => (globalThis as any).__lockedTest.engine.sweep());
      expect(swept).toBe(0);
      const verdict = await ext.evalSw(async (u: string) => {
        const t = (globalThis as any).__lockedTest;
        const tabs = await chrome.tabs.query({});
        const gateTab = tabs.find((x) => x.url === u) as chrome.tabs.Tab;
        return t.engine.navigation(gateTab.id, u);
      }, gateUrl);
      expect(verdict).toBe('allowed');
      await sleep(400);
      expect(gate.url()).toBe(gateUrl);
      expect(options.url()).toBe(optionsUrl);
      // A nested gate URL is never produced either.
      await gate.evaluate(() => { location.hash = '#http://reddit.test/y'; });
      await sleep(400);
      expect(gate.url().startsWith(`${ext.base}/blocked.html#`)).toBe(true);
    });
  });
});
