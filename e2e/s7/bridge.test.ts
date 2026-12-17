import { describe, expect, it } from 'vitest';
import { until } from '../harness/ext.ts';
import { HUB_ORIGIN } from '../harness/hub.ts';
import { snapshot, withEnv } from '../s3/kit.ts';
import { blankHubPage, seedStats, sendFrom, withHub } from './kit.ts';

const PING = { type: 'PING_EXTENSION', protocol: 1 };

describe('I-EXT-01 origin check', () => {
  it('the hub top frame is accepted; another origin, a sub-frame and a foreign page are all rejected', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const hub = await blankHubPage(ext);
      expect(await sendFrom(hub, ext.extId, PING)).toMatchObject({ ok: true, protocol: 1, incognitoAllowed: false });

      // A frame of the hub origin is not the top frame: refused by the engine (frameId !== 0).
      const parent = await ext.context.newPage();
      await parent.goto(`${HUB_ORIGIN}/__test/parent.html`);
      const frame = await until(() => parent.frames().find((f) => f.url().endsWith('/__test/frame.html')), { label: 'hub sub-frame' });
      expect(await frame.evaluate(([id, m]) => new Promise((res) => (globalThis as any).chrome.runtime.sendMessage(id, m, (r: unknown) => res(r))), [ext.extId, PING] as const)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

      // The dev build also lists http://localhost:5173: Chrome delivers it, and the engine still refuses it (origin must equal the hub).
      await ext.context.route('http://localhost:5173/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>dev</title>' }));
      const dev = await ext.context.newPage();
      await dev.goto('http://localhost:5173/');
      expect(await sendFrom(dev, ext.extId, PING)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

      // A page that is not listed at all never even gets `chrome.runtime.sendMessage`.
      await ext.context.route('https://evil.test/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>evil</title>' }));
      const evil = await ext.context.newPage();
      await evil.goto('https://evil.test/');
      expect(await sendFrom(evil, ext.extId, PING)).toEqual({ unavailable: true });
    });
  });
});

describe('I-EXT-02 Zod rejection and rate limit', () => {
  it('malformed payloads return a typed error with no stack, and the 21st message in a minute is rejected', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const hub = await blankHubPage(ext);
      for (const bad of [{ type: 'NOPE', protocol: 1 }, { type: 'PING_EXTENSION' }, { ...PING, extra: 1 }, { ...PING, pad: 'x'.repeat(5000) }, { type: 'PROPOSE_PRESET', protocol: 1, presetId: '../../x' }]) {
        const r = await sendFrom(hub, ext.extId, bad);
        expect(r).toMatchObject({ ok: false, protocol: 1, error: { code: 'INVALID_INPUT' } });
        expect(JSON.stringify(r)).not.toMatch(/\bstack\b|\.ts:\d|\.js:\d|\bat \S+ \(/);
      }
      // 5 used so far. 15 more succeed, the next is the 21st.
      for (let i = 0; i < 15; i++) expect((await sendFrom(hub, ext.extId, PING)).ok, `message ${i + 6}`).toBe(true);
      expect(await sendFrom(hub, ext.extId, PING)).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
    });
  });
});

describe('I-EXT-04 PROPOSE_PRESET', () => {
  it('opens the confirmation inside the extension; nothing exists until Confirm is pressed', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const hub = await blankHubPage(ext);
      const opened = ext.context.waitForEvent('page', { predicate: (p) => p.url().includes('options.html') || p.url() === 'about:blank' || p.url() === '' });
      expect(await sendFrom(hub, ext.extId, { type: 'PROPOSE_PRESET', protocol: 1, presetId: 'deep-work' })).toMatchObject({ ok: true, pending: true });
      const page = await opened;
      await page.waitForSelector('[data-testid=propose][data-state=confirm]');
      expect(page.url()).toBe(`${ext.base}/options.html#/propose/deep-work`);
      expect(await page.locator('[data-testid=propose-sites] li').count()).toBe(10);
      expect((await snapshot(ext)).sets).toHaveLength(0);
      expect(await ext.evalSw(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length)).toBe(0);

      await page.click('[data-testid=propose-cancel]');
      await page.waitForSelector('[data-testid=propose][data-state=cancelled]');
      expect((await snapshot(ext)).sets).toHaveLength(0);

      // Open it again and confirm: only now do a set and its rules exist.
      await page.goto(`${ext.base}/options.html#/propose/deep-work`);
      await page.reload();
      await page.click('[data-testid=propose-confirm]');
      await page.waitForSelector('[data-testid=propose][data-state=done]');
      const sets = (await snapshot(ext)).sets;
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({ name: 'Deep Work', rules: 10 });
    });
  });

  it('an unknown preset id is refused and opens nothing', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const hub = await blankHubPage(ext);
      const before = ext.context.pages().length;
      expect(await sendFrom(hub, ext.extId, { type: 'PROPOSE_PRESET', protocol: 1, presetId: 'not-a-preset' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(ext.context.pages().length).toBe(before);
    });
  });
});

describe('I-EXT-05 analytics summary privacy', () => {
  it('by default the JSON holds counts only: no hostnames, no URLs; sharing is opt-in', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      await seedStats(ext);
      const hub = await blankHubPage(ext);
      const r = await sendFrom(hub, ext.extId, { type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '7d' });
      expect(r.ok).toBe(true);
      expect(r.totals.blockedAttempts).toBeGreaterThan(0);
      const json = JSON.stringify(r);
      expect(json).not.toMatch(/secret-news|private-video|https?:|\.test|\.com/);
      expect(r.topDomains).toBeUndefined();

      expect((await ext.command({ t: 'prefs.set', v: 1, prefs: { shareTopDomains: true } })).ok).toBe(true);
      const shared = await sendFrom(hub, ext.extId, { type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '30d' });
      expect(shared.topDomains?.map((d: { domain: string }) => d.domain)).toContain('secret-news.test');
    });
  });
});

describe('I-INC-01 hub PING reports incognito access (second half, H-02)', () => {
  it('incognitoAllowed is false until the person allows it in chrome://extensions, then true', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const hub = await blankHubPage(ext);
      expect(await sendFrom(hub, ext.extId, PING)).toMatchObject({ ok: true, incognitoAllowed: false });
      await ext.allowIncognito();
      const again = await blankHubPage(ext);
      expect(await sendFrom(again, ext.extId, PING)).toMatchObject({ ok: true, incognitoAllowed: true });
    });
  });
});

describe('OPEN_EXTENSION_DASHBOARD', () => {
  it('opens the requested dashboard page, and a second request inside ten seconds is refused', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const hub = await blankHubPage(ext);
      const opened = ext.context.waitForEvent('page', { predicate: (p) => p.url().includes('options.html') || p.url() === '' || p.url() === 'about:blank' });
      expect(await sendFrom(hub, ext.extId, { type: 'OPEN_EXTENSION_DASHBOARD', protocol: 1, route: 'journal' })).toMatchObject({ ok: true });
      const page = await opened;
      await page.waitForSelector('[data-testid=options][data-page=journal]');
      expect(await sendFrom(hub, ext.extId, { type: 'OPEN_EXTENSION_DASHBOARD', protocol: 1 })).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
    });
  });
});
