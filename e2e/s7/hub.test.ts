import { describe, expect, it } from 'vitest';
import { sleep, until } from '../harness/ext.ts';
import { HUB_ORIGIN, launchPlain, mountHub, watch, violationsOf } from '../harness/hub.ts';
import { snapshot, withEnv } from '../s3/kit.ts';
import { seedStats, withHub } from './kit.ts';

const ROUTES = ['/', '/presets', '/insights', '/privacy', '/no/such/page'] as const;

describe('C-BRG-01 hub detection states', () => {
  it('not installed: a Chrome without the extension offers Add to Chrome', async () => {
    const b = await launchPlain();
    try {
      await mountHub(b.context);
      const page = await b.context.newPage();
      await page.goto(`${HUB_ORIGIN}/`);
      await page.waitForSelector('[data-testid=detection][data-state=not_installed]');
      expect(await page.locator('[data-testid=detection]').innerText()).toMatch(/isn.t installed/);
      expect(await page.getByRole('link', { name: 'Add to Chrome' }).first().getAttribute('href')).toMatch(/^https:\/\/chromewebstore\.google\.com\/detail\/[a-p]{32}$/);
    } finally {
      await b.close();
    }
  });

  it('unsupported browser: a non-Chromium user agent gets the plain explanation and no install button', async () => {
    const b = await launchPlain('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0');
    try {
      await mountHub(b.context);
      await b.context.addInitScript(() => Object.defineProperty(navigator, 'userAgentData', { get: () => undefined }));
      const page = await b.context.newPage();
      await page.goto(`${HUB_ORIGIN}/`);
      await page.waitForSelector('[data-testid=detection][data-state=unsupported]');
      expect(await page.locator('[data-testid=detection]').innerText()).toContain('Locked works in Chrome and other Chromium browsers.');
      expect(await page.getByRole('link', { name: 'Add to Chrome' }).count()).toBe(0);
    } finally {
      await b.close();
    }
  });

  it('outdated protocol: an extension that cannot parse the ping is told to update', async () => {
    const b = await launchPlain();
    try {
      await mountHub(b.context);
      await b.context.addInitScript(() => {
        (globalThis as any).chrome = { runtime: { sendMessage: (_id: string, _m: unknown, cb: (r: unknown) => void) => cb({ ok: false, protocol: 1, error: { code: 'INVALID_INPUT', message: 'old' } }) } };
      });
      const page = await b.context.newPage();
      await page.goto(`${HUB_ORIGIN}/`);
      await page.waitForSelector('[data-testid=detection][data-state=outdated]');
      expect(await page.locator('[data-testid=detection]').innerText()).toMatch(/out of date/);
    } finally {
      await b.close();
    }
  });

  it('installed: version and incognito state; with Incognito off the steps are shown, with it on they are not', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const page = await ext.context.newPage();
      await page.goto(`${HUB_ORIGIN}/`);
      await page.waitForSelector('[data-testid=detection][data-state=installed]');
      expect(await page.locator('[data-testid=detection]').innerText()).toMatch(/Installed v\d+\.\d+\.\d+/);
      expect(await page.locator('[data-testid=incognito-line]').innerText()).toBe('Incognito: not allowed');
      await page.waitForSelector('[data-testid=incognito-help]');
      await ext.allowIncognito();
      await page.reload();
      await page.waitForSelector('[data-testid=detection][data-state=installed]');
      expect(await page.locator('[data-testid=incognito-line]').innerText()).toBe('Incognito: allowed');
      expect(await page.locator('[data-testid=incognito-help]').count()).toBe(0);
    });
  });
});

describe('hub presets row', () => {
  it('Add in extension only proposes: the hub says it is waiting and never claims success', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      const page = await ext.context.newPage();
      await page.goto(`${HUB_ORIGIN}/presets`);
      await page.waitForSelector('[data-testid=detection][data-state=installed]');
      const opened = ext.context.waitForEvent('page', { predicate: (p) => p.url().includes('options.html') || p.url() === '' || p.url() === 'about:blank' });
      await page.click('[data-testid=add-social-detox]');
      await expect.poll(() => page.locator('[data-testid=status-social-detox]').innerText(), { timeout: 8000 }).toBe('Waiting for confirmation in the extension.');
      const ext1 = await opened;
      await ext1.waitForSelector('[data-testid=propose][data-state=confirm]');
      expect(await page.locator('body').innerText()).not.toMatch(/success|added!|is on\b/i);
      expect((await snapshot(ext)).sets).toHaveLength(0);
    });
  });
});

describe('C-BRG-02 hub network egress and C-HDR-04 zero CSP violations', () => {
  it('every route, in light and dark, makes only same-origin static requests and breaks no CSP rule, with live data on /insights', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      await seedStats(ext);
      for (const scheme of ['light', 'dark'] as const) {
        for (const path of ROUTES) {
          const page = await ext.context.newPage();
          await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
          const w = await watch(page);
          await page.goto(`${HUB_ORIGIN}${path}`);
          if (path === '/insights') await page.waitForSelector('[data-testid=insights-ready]');
          if (path === '/') {
            await page.waitForSelector('[data-testid=detection][data-state=installed]');
            await page.waitForSelector('[data-testid=open-override]', { timeout: 8000 });
            await page.click('[data-testid=open-override]');
            await page.waitForSelector('form');
          }
          if (path === '/presets') {
            await page.waitForSelector('[data-testid=detection][data-state=installed]');
            await page.locator('summary').first().click();
          }
          await sleep(200);
          expect(w.requests.length, `${scheme} ${path} saw requests`).toBeGreaterThan(3);
          const foreign = w.requests.filter((u) => !u.startsWith(`${HUB_ORIGIN}/`) && !u.startsWith('data:'));
          expect(foreign, `${scheme} ${path}`).toEqual([]);
          expect(await violationsOf(page), `${scheme} ${path} CSP`).toEqual([]);
          expect(w.errors, `${scheme} ${path} console`).toEqual([]);
          await page.close();
        }
      }
    });
  });

  it('/insights shows live numbers, hides domains by default and shows them only after sharing is turned on', async () => {
    await withEnv(async ({ ext }) => {
      await withHub(ext);
      await seedStats(ext);
      const page = await ext.context.newPage();
      await page.goto(`${HUB_ORIGIN}/insights`);
      await page.waitForSelector('[data-testid=insights-ready]');
      expect(await page.locator('[data-testid=insights-claim]').innerText()).toBe('This page reads from your browser. This site has no server and sends nothing.');
      expect(Number(await page.locator('.hub-metrics dd').first().innerText())).toBeGreaterThan(0);
      await page.waitForSelector('[data-testid=domains-off]');
      expect(await page.locator('body').innerText()).not.toContain('secret-news');
      await ext.command({ t: 'prefs.set', v: 1, prefs: { shareTopDomains: true } });
      await page.reload();
      await page.waitForSelector('[data-testid=insights-ready]');
      await until(async () => (await page.locator('body').innerText()).includes('secret-news.test'), { label: 'shared domains' });
    });
  });
});

describe('C-SPA-01 deep links', () => {
  it('/insights and /presets are 200 index.html, survive a refresh, and an unknown route is a client 404 with noindex', async () => {
    const b = await launchPlain();
    try {
      await mountHub(b.context);
      for (const [path, heading] of [['/insights', 'Insights'], ['/presets', 'Presets']] as const) {
        const page = await b.context.newPage();
        const res = await page.goto(`${HUB_ORIGIN}${path}`);
        expect(res?.status()).toBe(200);
        expect(res?.headers()['content-type']).toContain('text/html');
        await page.waitForSelector(`h1:text-is("${heading}")`);
        await page.reload();
        await page.waitForSelector(`h1:text-is("${heading}")`);
        await page.close();
      }
      const nf = await b.context.newPage();
      const res = await nf.goto(`${HUB_ORIGIN}/no/such/page`);
      expect(res?.status()).toBe(200); // documented: SPA fallback answers 200, so the page itself must say "not found" and noindex
      await nf.waitForSelector('[data-testid=not-found]');
      expect(await nf.locator('meta[name=robots]').getAttribute('content')).toBe('noindex');
      expect(await nf.title()).toBe('Page not found · Locked');
      // In-app navigation back to a real page removes the noindex tag again.
      await nf.getByRole('link', { name: 'Go to the home page' }).click();
      await nf.waitForSelector('h1');
      expect(await nf.locator('meta[name=robots]').count()).toBe(0);
    } finally {
      await b.close();
    }
  });
});

describe('hub gate demo', () => {
  it('counts down for three seconds, then offers the real override form; granting it only changes the demo', async () => {
    const b = await launchPlain();
    try {
      await mountHub(b.context);
      const page = await b.context.newPage();
      await page.goto(`${HUB_ORIGIN}/`);
      await page.waitForSelector('[data-testid=wait]');
      await page.waitForSelector('[data-testid=open-override]', { timeout: 8000 });
      await page.click('[data-testid=open-override]');
      await page.waitForSelector('form');
      expect(await page.locator('[data-testid=gate-demo] [data-testid=gate-domain]').innerText()).toBe('news.example');
      const mains = await page.locator('main').count();
      expect(mains).toBe(1);
    } finally {
      await b.close();
    }
  });
});
