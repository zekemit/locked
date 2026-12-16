import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { until, type Ext } from '../harness/ext.ts';
import { addRule, blockHosts, snapshot, withEnv } from '../s3/kit.ts';

const popupUrl = (ext: Ext, tab: string | 'none') => `${ext.base}/popup.html#tab=${tab === 'none' ? 'none' : encodeURIComponent(tab)}`;

async function openPopup(ext: Ext, tab: string | 'none', size = { width: 360, height: 276 }): Promise<Page> {
  const page = await ext.context.newPage();
  await page.setViewportSize(size);
  await page.goto(popupUrl(ext, tab));
  await page.waitForSelector('[data-testid=popup]:not([data-state=loading])');
  return page;
}

const state = (p: Page) => p.locator('[data-testid=popup]').getAttribute('data-state');

describe('V-LAY-01 popup geometry', () => {
  it('is 360 px wide and 276 px tall in the default state, with no scrollbar', async () => {
    await withEnv(async ({ ext }) => {
      const page = await openPopup(ext, 'https://example.test/');
      expect(await state(page)).toBe('ready');
      const box = await page.evaluate(() => ({ pop: document.querySelector('.pop')!.getBoundingClientRect().toJSON(), sh: document.documentElement.scrollHeight, sw: document.documentElement.scrollWidth, ch: document.documentElement.clientHeight, cw: document.documentElement.clientWidth }));
      expect(box.pop.width).toBe(360);
      expect(box.pop.height).toBe(276);
      expect(box.sh).toBeLessThanOrEqual(box.ch); // nothing to scroll
      expect(box.sw).toBeLessThanOrEqual(box.cw);
    });
  });

  it('grows to at most 560 px and then scrolls inside the body, never the page', async () => {
    await withEnv(async ({ ext }) => {
      const page = await openPopup(ext, 'https://example.test/', { width: 360, height: 800 });
      await page.evaluate(() => {
        const filler = document.createElement('div');
        filler.dataset.testid = 'filler';
        filler.className = 'pop__stack';
        filler.append(...Array.from({ length: 40 }, (_, i) => Object.assign(document.createElement('p'), { textContent: `row ${i}` })));
        document.querySelector('.pop__body')!.append(filler);
      });
      const m = await page.evaluate(() => {
        const pop = document.querySelector('.pop')!;
        const body = document.querySelector('.pop__body')!;
        return { popH: pop.getBoundingClientRect().height, scrolls: body.scrollHeight > body.clientHeight, overflowY: getComputedStyle(body).overflowY, docScroll: document.documentElement.scrollHeight > document.documentElement.clientHeight };
      });
      expect(m.popH).toBe(560);
      expect(m.scrolls).toBe(true);
      expect(m.overflowY).toBe('auto');
      expect(m.docScroll).toBe(false);
    });
  });

  it('stays usable at 200% zoom: no horizontal overflow and every control is at least 24 CSS px', async () => {
    await withEnv(async ({ ext }) => {
      const page = await ext.context.newPage();
      const cdp = await ext.context.newCDPSession(page);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 276, deviceScaleFactor: 2, mobile: false });
      await page.goto(popupUrl(ext, 'https://example.test/'));
      await page.waitForSelector('[data-testid=popup]:not([data-state=loading])');
      const m = await page.evaluate(() => {
        const targets = [...document.querySelectorAll<HTMLElement>('button, a[href], [role=radio]')].map((e) => e.getBoundingClientRect());
        return { dpr: window.devicePixelRatio, small: targets.filter((r) => r.width < 24 || r.height < 24).length, count: targets.length, overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth };
      });
      expect(m.dpr).toBe(2);
      expect(m.count).toBeGreaterThan(4);
      expect(m.small).toBe(0);
      expect(m.overflowX).toBe(false);
    });
  });
});

describe('V-STA-01 popup states', () => {
  it('first run: a fresh profile can still block the current site and points to the dashboard setup', async () => {
    await withEnv(async ({ ext }) => {
      const page = await openPopup(ext, 'https://example.test/');
      expect(await state(page)).toBe('ready');
      await expect(page.locator('[data-testid=first-run]').textContent()).resolves.toBe('Set up Locked');
      await expect(page.locator('[data-testid=block]').count()).resolves.toBe(1);
      // once a set exists the footer goes back to the saved-today metric
      await page.locator('[data-testid=block]').click();
      await until(async () => (await state(page)) === 'blocked', { label: 'blocked' });
      await expect(page.locator('[data-testid=saved-today]').textContent()).resolves.toBe('Nothing blocked today');
    });
  });

  it('restricted: a tab Chrome gives no URL for (tab.url undefined) and chrome:// pages say so and offer no block button', async () => {
    await withEnv(async ({ ext }) => {
      for (const tab of ['none', 'chrome://extensions'] as const) {
        const page = await openPopup(ext, tab);
        expect(await state(page)).toBe('restricted');
        await expect(page.locator('[data-testid=quiet]').textContent()).resolves.toContain("Locked can't block this page.");
        await expect(page.locator('[data-testid=block]').count()).resolves.toBe(0);
      }
    });
  });

  it('a real tab is restricted when its URL is hidden: the popup opened as a tab sees only its own page', async () => {
    await withEnv(async ({ ext }) => {
      const page = await ext.context.newPage();
      await page.goto(`${ext.base}/popup.html`);
      await page.waitForSelector('[data-testid=popup]:not([data-state=loading])');
      expect(await state(page)).toBe('restricted');
    });
  });

  it('protected host: Locked refuses to block itself, but a protected ancestor still offers the exact host (D20)', async () => {
    await withEnv(async ({ ext }) => {
      const page = await openPopup(ext, 'https://chrome.google.com/webstore/detail/x');
      expect(await state(page)).toBe('protected');
      await expect(page.locator('[data-testid=quiet]').textContent()).resolves.toContain("Locked can't block itself.");

      const www = await openPopup(ext, 'https://www.google.com/search?q=x');
      expect(await state(www)).toBe('ready');
      await expect(www.locator('[data-testid=block]').textContent()).resolves.toBe('Block www.google.com');
    });
  });

  it('IP address and localhost are offered as an exact address with a caption', async () => {
    await withEnv(async ({ ext }) => {
      const page = await openPopup(ext, 'http://127.0.0.1:8080/');
      await expect(page.locator('[data-testid=strip]').textContent()).resolves.toContain('exact address');
    });
  });

  it('committing: Block shows its busy label, then the tab becomes already-blocked with no Unblock control', async () => {
    await withEnv(async ({ ext }) => {
      const page = await openPopup(ext, 'https://example.test/');
      const labels: string[] = [];
      await page.exposeFunction('__label', (t: string) => labels.push(t));
      await page.evaluate(() => {
        new MutationObserver(() => (window as any).__label(document.querySelector('[data-testid=block]')?.textContent ?? '')).observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      await page.locator('[data-testid=block]').click();
      await until(async () => (await state(page)) === 'blocked', { label: 'popup shows blocked' });
      expect(labels).toContain('Blocking…');
      await expect(page.locator('.pop__head .lk-pill').textContent()).resolves.toContain('Locked');
      await expect(page.getByRole('button', { name: /unblock|remove|turn off/i }).count()).resolves.toBe(0);
      await expect(page.locator('[data-testid=manage]').textContent()).resolves.toContain('Manage in dashboard');
      const snap = await snapshot(ext);
      expect(snap.sets.map((s: { name: string }) => s.name)).toContain('Quick block');
    });
  });

  it('already blocked: a site in an existing set shows Locked and the dashboard link, nothing that weakens the block', async () => {
    await withEnv(async ({ ext }) => {
      await blockHosts(ext, ['news.test']);
      const page = await openPopup(ext, 'https://news.test/story');
      expect(await state(page)).toBe('blocked');
      await expect(page.locator('[data-testid=block]').count()).resolves.toBe(0);
      await expect(page.locator('[data-testid=manage]').count()).resolves.toBe(1);
    });
  });

  it('active override: shows the time left and ends the override on request', async () => {
    await withEnv(async ({ ext }) => {
      await blockHosts(ext, ['news.test']);
      await ext.evalSw(async () => {
        const t = (globalThis as any).__lockedTest;
        const sender = { tabId: 4242, incognito: false };
        const g = await t.engine.command({ t: 'gate.open', v: 1, originalUrl: 'https://news.test/story' }, sender);
        const r = await t.engine.command({ t: 'override.request', v: 1, gateKey: g.data.gateKey, category: 'quick_lookup', reason: '', durationMin: 5 }, sender);
        if (!r.ok) throw new Error(JSON.stringify(r));
      });
      const page = await openPopup(ext, 'https://news.test/story');
      expect(await state(page)).toBe('override');
      await expect(page.locator('[data-testid=override-left]').textContent()).resolves.toMatch(/^[0-5]:\d\d left$/);
      await page.locator('[data-testid=end-override]').click();
      await until(async () => (await state(page)) === 'blocked', { label: 'override ended' });
    });
  });

  it('degraded: the reduced-mode caption is shown and blocking still works', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await blockHosts(ext, ['news.test']);
      await ext.evalSw(async () => { (globalThis as any).__lockedTest.poisonDnr(true); });
      await addRule(ext, setId, 'other.test'); // the rule is saved; only the DNR mirror fails, so the engine degrades
      const page = await openPopup(ext, 'https://example.test/');
      await expect(page.locator('[data-testid=degraded-banner]').textContent()).resolves.toContain('Blocking still works');
    });
  });
});
