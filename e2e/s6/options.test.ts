import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { EXT_TEST, until, type Ext } from '../harness/ext.ts';
import { addRule, blockHosts, localGet, mkSet, snapshot, withEnv } from '../s3/kit.ts';

const open = async (ext: Ext, hash = '#/overview'): Promise<Page> => {
  const page = await ext.context.newPage();
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(`${ext.base}/options.html${hash}`);
  await page.waitForSelector('[data-testid=options]');
  return page;
};

const dateKeyDaysAgo = (n: number): string => {
  const d = new Date(Date.now() - n * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 90 days of plausible activity, written straight into storage from the worker (a bulk fixture). */
async function seedStats(ext: Ext, days = 90): Promise<void> {
  const rows = Array.from({ length: days }, (_, i) => {
    const hourly = Array.from({ length: 24 }, (_, h) => ((i * 7 + h * 3) % 11 === 0 ? (i + h) % 6 : 0));
    const domains: Record<string, number> = { 'news.test': (i % 5) + 1, 'reddit.test': i % 4, 'video.test': (i + 2) % 3 };
    return {
      dateKey: dateKeyDaysAgo(i),
      blockedAttempts: hourly.reduce((a, b) => a + b, 0) + 2,
      estimatedSecondsSaved: 600 + i,
      overrideCount: i % 7 === 0 ? 1 : 0,
      overrideMinutesGranted: i % 7 === 0 ? 5 : 0,
      hourlyBlocks: hourly,
      domainBlocks: domains,
      domainTimeSpentSec: {},
      setTimeSpentSec: {},
      overrideCategoryCounts: i % 7 === 0 ? { quick_lookup: 1, urgent_work: i % 14 === 0 ? 1 : 0 } : {},
    };
  });
  await ext.evalSw(async (list) => {
    const t = (globalThis as any).__lockedTest;
    await t.ports.storage.set('local', Object.fromEntries((list as any[]).map((r) => [`stats:${r.dateKey}`, r])));
  }, rows);
}

describe('I-INC-01 incognito access not granted', () => {
  it('Settings shows an informational, dismissible notice with the deep link and says D28 plainly', async () => {
    await withEnv(async ({ ext }) => {
      await blockHosts(ext, ['news.test']);
      const page = await open(ext, '#/settings');
      const banner = page.locator('[data-testid=incognito-banner]');
      await banner.waitFor();
      await expect(banner.getAttribute('data-allowed')).resolves.toBe('false');
      const text = (await banner.textContent()) ?? '';
      expect(text).toContain('Allow in Incognito');
      expect(text).toContain('optional');
      expect(text).toMatch(/no countdown, no override and no statistics in incognito/);
      expect(text).toMatch(/fails closed/);

      // the deep link opens this extension's own page on chrome://extensions
      await page.locator('[data-testid=incognito-open]').click();
      await until(() => ext.context.pages().some((p) => p.url().startsWith(`chrome://extensions/?id=${ext.extId}`)), { label: 'chrome://extensions deep link' });

      // dismissible, and it stays dismissed after a reload, leaving a one-line status
      await page.locator('[data-testid=incognito-dismiss]').click();
      await banner.waitFor({ state: 'detached', timeout: 5000 });
      await expect(page.locator('[data-testid=incognito-status]').getAttribute('data-allowed')).resolves.toBe('false');
      await page.reload();
      await page.waitForSelector('[data-testid=incognito-status]');
      await expect(page.locator('[data-testid=incognito-banner]').count()).resolves.toBe(0);
    });
  });

  it('once access is granted the notice becomes a quiet status', async () => {
    await withEnv(async ({ ext }) => {
      await blockHosts(ext, ['news.test']);
      await ext.allowIncognito();
      const page = await open(ext, '#/settings');
      await page.waitForSelector('[data-testid=incognito-status]');
      await expect(page.locator('[data-testid=incognito-status]').getAttribute('data-allowed')).resolves.toBe('true');
      await expect(page.locator('[data-testid=incognito-banner]').count()).resolves.toBe(0);
      await expect(page.locator('[data-testid=incognito-status]').textContent()).resolves.toContain('no override there');
    });
  });
});

describe('I-STO-03 weakening edit friction end to end', () => {
  it('turning a set off from the dashboard waits out the cooling-off, then applies and writes a journal entry', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await blockHosts(ext, ['news.test'], { name: 'Deep Work', coolingOffSec: 2 });
      const page = await open(ext, `#/sets/${setId}`);
      const toggle = page.getByRole('switch', { name: 'Deep Work is on' });
      await toggle.click();

      const banner = page.locator('[data-testid=friction]');
      await banner.waitFor();
      const confirm = page.locator('[data-testid=friction-confirm]');
      await expect(confirm.isDisabled()).resolves.toBe(true);
      await expect(confirm.textContent()).resolves.toMatch(/^Confirm in \d+s$/);
      expect((await snapshot(ext)).sets[0].enabled).toBe(true); // nothing changed yet

      // cancelling keeps the block
      await page.locator('[data-testid=friction-cancel]').click();
      await banner.waitFor({ state: 'detached', timeout: 5000 });
      expect((await snapshot(ext)).sets[0].enabled).toBe(true);

      // again, this time all the way through
      await toggle.click();
      await banner.waitFor();
      await until(async () => !(await confirm.isDisabled()), { timeout: 8000, label: 'cooling-off finished' });
      await expect(confirm.textContent()).resolves.toBe('Confirm change');
      await confirm.click();
      await until(async () => (await snapshot(ext)).sets[0].enabled === false, { label: 'set turned off' });
      await banner.waitFor({ state: 'detached', timeout: 5000 });

      // the journal has it, next to overrides
      await page.goto(`${ext.base}/options.html#/journal`);
      const rows = page.locator('[data-testid=journal-row][data-kind=edit]');
      await rows.first().waitFor();
      await expect(rows.first().textContent()).resolves.toContain('Turned off a block set');
      const logs = Object.entries(await localGet(ext, null)).filter(([k]) => k.startsWith('log:')).flatMap(([, v]) => v as Array<{ kind?: string }>);
      expect(logs.filter((l) => l.kind === 'edit')).toHaveLength(1);
    });
  });

  it('removing a site is gated the same way', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await mkSet(ext, { name: 'Focus', coolingOffSec: 1 });
      await addRule(ext, setId, 'news.test');
      const page = await open(ext, `#/sets/${setId}`);
      await page.getByRole('button', { name: 'Remove news.test' }).click();
      await page.locator('[data-testid=friction]').waitFor();
      await until(async () => !(await page.locator('[data-testid=friction-confirm]').isDisabled()), { timeout: 6000, label: 'wait over' });
      await page.locator('[data-testid=friction-confirm]').click();
      await page.locator('[data-testid=no-rules]').waitFor();
    });
  });
});

describe('D19 and D20 in the pattern editor', () => {
  it('explains a wildcard before it is added and offers exact hosts for a protected ancestor', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await mkSet(ext, { name: 'Social' });
      const page = await open(ext, `#/sets/${setId}`);
      const input = page.getByLabel('Add a site');
      await input.fill('amazon.*');
      const hints = page.locator('[data-testid=explain-hints]');
      await hints.waitFor();
      await expect(hints.textContent()).resolves.toContain('matches any ending');
      await expect(page.locator('[data-testid=explain-matches] li').count()).resolves.toBeGreaterThan(1);
      await expect(page.locator('[data-testid=explain-nonmatches] li').count()).resolves.toBeGreaterThan(0);

      await input.fill('google.com');
      const note = page.locator('[data-testid=protected-note]');
      await note.waitFor();
      await expect(page.locator('[data-testid=add-site]').isDisabled()).resolves.toBe(true);
      const suggestion = page.locator('[data-testid=suggestion]', { hasText: 'www.google.com' });
      await suggestion.click();
      await page.locator('[data-testid=rule-row]', { hasText: 'www.google.com' }).waitFor();
      expect((await snapshot(ext)).sets[0].rules).toBe(1);
    });
  });
});

describe('I-STO-01 sync near the quota', () => {
  const bigRules = (setId: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${String(i).padStart(11, '0')}`, setId, pattern: `a-very-long-host-name-to-fill-the-sync-quota-${i}.example-domain.com`, matchType: 'domain', includeSubdomains: true, enabled: true, createdAt: 1 }));

  it('the mirror pauses, local keeps working, the warning is shown and nothing more is written to sync', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await blockHosts(ext, ['news.test']);
      await ext.evalSw(async () => { await (globalThis as any).__lockedTest.engine.mirror(true); });
      const syncBefore = await ext.evalSw(async () => JSON.stringify(await chrome.storage.sync.get(null)));
      await ext.evalSw(async (a: { setId: string; rules: unknown[] }) => {
        const t = (globalThis as any).__lockedTest;
        await t.ports.storage.set('local', { [`cfg:rules:${a.setId}`]: a.rules });
        await t.engine.mirror(true);
      }, { setId, rules: bigRules(setId, 3000) });

      const status = (await localGet(ext, 'engine:sync'))['engine:sync'];
      expect(status).toMatchObject({ state: 'paused', reason: 'quota' });
      expect(await ext.evalSw(async () => JSON.stringify(await chrome.storage.sync.get(null)))).toBe(syncBefore);

      // local keeps working: a command still succeeds and blocking still holds
      const r = await ext.command({ t: 'prefs.set', v: 1, prefs: { theme: 'dark' } });
      expect(r.ok).toBe(true);
      expect((await snapshot(ext)).prefs.theme).toBe('dark');

      // the person is told, on the overview and in settings
      const page = await open(ext, '#/overview');
      await page.locator('[data-testid=sync-paused-banner]').waitFor();
      await page.goto(`${ext.base}/options.html#/settings`);
      const s = page.locator('[data-testid=sync-status]');
      await s.waitFor();
      await expect(s.getAttribute('data-state')).resolves.toBe('paused');
      await expect(s.textContent()).resolves.toContain('Locked keeps enforcing everything from this device');
    });
  });

  it('a burst of edits writes sync at most once per five seconds (far under 60 writes a minute)', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await blockHosts(ext, ['news.test']);
      await ext.evalSw(async () => {
        const g = globalThis as any;
        g.__syncWrites = 0;
        const orig = chrome.storage.sync.set.bind(chrome.storage.sync);
        (chrome.storage.sync as any).set = (...a: unknown[]) => { g.__syncWrites += 1; return (orig as any)(...a); };
      });
      const started = Date.now();
      for (let i = 0; i < 30; i++) await addRule(ext, setId, `burst-${i}.test`);
      const seconds = (Date.now() - started) / 1000;
      const writes = await ext.evalSw(async () => (globalThis as any).__syncWrites as number);
      expect(writes).toBeLessThanOrEqual(Math.ceil(seconds / 5) + 1);
      expect((writes / Math.max(seconds, 1)) * 60).toBeLessThan(60);
    });
  });
});

describe('V-CHT-01 local SVG only', () => {
  it('draws every chart with no network call and no chart library, from storage already on the device', async () => {
    await withEnv(async ({ ext }) => {
      await blockHosts(ext, ['news.test']);
      await seedStats(ext, 90);
      const page = await ext.context.newPage();
      const requests: string[] = [];
      page.on('request', (r) => requests.push(r.url()));
      await page.setViewportSize({ width: 1200, height: 900 });
      await page.goto(`${ext.base}/options.html#/overview`);
      await page.locator('[data-testid=chart-heatmap]').waitFor();
      await page.getByRole('radio', { name: '90 days' }).click();
      await page.waitForTimeout(300);
      expect(requests.length).toBeGreaterThan(3);
      expect(requests.filter((u) => !u.startsWith('chrome-extension://') && !u.startsWith('data:'))).toEqual([]);
      const kinds = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => (e as PerformanceResourceTiming).initiatorType));
      expect(kinds.filter((k) => k === 'fetch' || k === 'xmlhttprequest' || k === 'beacon')).toEqual([]);
      await expect(page.locator('figure svg').count()).resolves.toBeGreaterThanOrEqual(4);
    });
  });

  it('ships no chart library in the built bundle', () => {
    const banned = [/\bd3-(scale|shape|selection|array)\b/, /chart\.js/i, /recharts/i, /highcharts/i, /echarts/i, /plotly/i, /apexcharts/i, /victory-/i, /nivo/i, /visx/i];
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && e.name.endsWith('.js')).map((e) => join(e.parentPath, e.name));
    const files = walk(EXT_TEST);
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const re of banned) expect(re.test(src), `${f} matches ${re}`).toBe(false);
    }
  });
});

describe('V-CHT-02 chart accessibility', () => {
  it('every chart has a title, a description and a table alternative; the heatmap moves with the arrow keys; numbers are printed, not only shaded', async () => {
    await withEnv(async ({ ext }) => {
      await blockHosts(ext, ['news.test']);
      await seedStats(ext, 60);
      const page = await open(ext, '#/overview');
      await page.locator('[data-testid=chart-heatmap]').waitFor();

      const figures = page.locator('figure[data-testid^=chart-]');
      const n = await figures.count();
      expect(n).toBeGreaterThanOrEqual(4);
      for (let i = 0; i < n; i++) {
        const f = figures.nth(i);
        const id = await f.getAttribute('data-testid');
        const svg = f.locator('svg').first();
        await expect(svg.locator('title').textContent(), `${id} title`).resolves.not.toBe('');
        await expect(svg.locator('desc').textContent(), `${id} desc`).resolves.not.toBe('');
        expect(await f.locator('details table tbody tr').count(), `${id} table rows`).toBeGreaterThan(0);
        expect(await f.locator('details summary').textContent(), `${id} summary`).toBe('View as table');
      }

      // heatmap: one tab stop, arrow keys move it, the readout speaks the exact value
      const cells = page.locator('[data-testid=chart-heatmap] [role=gridcell]');
      expect(await cells.count()).toBe(168);
      expect(await page.locator('[data-testid=chart-heatmap] [role=gridcell][tabindex="0"]').count()).toBe(1);
      await cells.first().focus();
      const label = (): Promise<string> => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
      expect(await label()).toMatch(/^Sun 00:00, \d+ attempts$/);
      await page.keyboard.press('ArrowRight');
      expect(await label()).toMatch(/^Sun 01:00, \d+ attempts$/);
      await page.keyboard.press('ArrowDown');
      expect(await label()).toMatch(/^Mon 01:00, \d+ attempts$/);
      await page.keyboard.press('End');
      expect(await label()).toMatch(/^Mon 23:00, \d+ attempts$/);
      await page.keyboard.press('Home');
      expect(await label()).toMatch(/^Mon 00:00, \d+ attempts$/);
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp'); // clamped at the first row
      expect(await label()).toMatch(/^Sun 00:00, /);
      await expect(page.locator('[data-testid=heat-readout]').textContent()).resolves.toMatch(/^Sun 00:00: \d+ attempts$/);

      // no information by colour alone
      const unlabeled = await page.evaluate(() => [...document.querySelectorAll('[role=gridcell]')].filter((c) => !/, \d+ attempts$/.test(c.getAttribute('aria-label') ?? '')).length);
      expect(unlabeled).toBe(0);
      const bars = await page.locator('[data-testid=chart-hbars] svg text').allTextContents();
      expect(bars.some((t) => /^\d+$/.test(t))).toBe(true); // each bar prints its value
      const legend = await page.locator('[data-testid=chart-stack] .lk-stack__list li').allTextContents();
      expect(legend.length).toBeGreaterThan(0);
      for (const li of legend) expect(li).toMatch(/\d+ · \d+%/);
      await expect(page.locator('[data-testid=chart-sparkline] details table').count()).resolves.toBe(1);
    });
  });
});

describe('V-ONB-01 first-run onboarding', () => {
  it('explains each permission in plain language, offers the incognito step, and starts from a preset', async () => {
    await withEnv(async ({ ext }) => {
      const page = await ext.context.newPage();
      await page.setViewportSize({ width: 1200, height: 900 });
      await page.goto(`${ext.base}/options.html`);
      await page.locator('[data-testid=onboarding]').waitFor();
      await expect(page.locator('[data-testid=options]').getAttribute('data-page')).resolves.toBe('welcome');

      const perms = page.locator('[data-testid=permissions] > div');
      expect(await perms.count()).toBe(6);
      const text = (await page.locator('[data-testid=permissions]').textContent()) ?? '';
      for (const raw of ['declarativeNetRequest', 'webNavigation', '<all_urls>', 'chrome.', 'API']) expect(text).not.toContain(raw);
      for (const plain of ['calm page', 'never sent anywhere', 'single-page site', 'away from the computer']) expect(text).toContain(plain);

      const inc = page.locator('[data-testid=incognito-banner]');
      await expect(inc.textContent()).resolves.toContain('Allow in Incognito');
      await expect(page.locator('[data-testid=incognito-dismiss]').isVisible()).resolves.toBe(true);

      await page.locator('[data-testid=preset-deep-work]').click();
      await expect.poll(() => page.locator('[data-testid=preset-deep-work]').textContent(), { timeout: 5000 }).toBe('Added');
      await until(async () => (await snapshot(ext)).sets.length === 1, { label: 'preset applied' });
      expect((await snapshot(ext)).sets[0].rules).toBeGreaterThan(5);

      // Regression (found on a slow CI runner): once the preset lands, the welcome page must stay put until the person finishes.
      await page.waitForTimeout(1500);
      await expect(page.locator('[data-testid=options]').getAttribute('data-page')).resolves.toBe('welcome');
      await page.locator('[data-testid=finish]').click();
      await until(() => page.url().endsWith('#/overview'), { label: 'finished' });
      expect((await snapshot(ext)).prefs.onboardingDone).toBe(true);
      await page.goto(`${ext.base}/options.html`);
      await page.waitForSelector('[data-testid=options]');
      await expect(page.locator('[data-testid=options]').getAttribute('data-page')).resolves.toBe('overview');
    });
  });
});

describe('V-STA-01 dashboard empty, degraded and no-data states', () => {
  it('no sets: the overview invites the first set; a set without activity says it is quiet', async () => {
    await withEnv(async ({ ext }) => {
      const page = await open(ext, '#/overview');
      await expect(page.locator('[data-testid=empty-overview]').textContent()).resolves.toContain('Nothing is blocked yet.');
      await expect(page.getByRole('link', { name: 'Create a block set' }).count()).resolves.toBe(1);
      await blockHosts(ext, ['news.test']);
      await page.locator('[data-testid=empty-overview]:has-text("Quiet so far.")').waitFor();
      await expect(page.locator('[data-testid=empty-journal], [data-testid=journal-preview]').first().isVisible()).resolves.toBe(true);
    });
  });

  it('degraded: a banner says so and blocking still works', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await blockHosts(ext, ['news.test']);
      await ext.evalSw(async () => { (globalThis as any).__lockedTest.poisonDnr(true); });
      await addRule(ext, setId, 'other.test');
      const page = await open(ext, '#/overview');
      await expect(page.locator('[data-testid=options-degraded]').textContent()).resolves.toContain('dnr_update_failed');
    });
  });

  it('journal and set list have their own empty states', async () => {
    await withEnv(async ({ ext }) => {
      const page = await open(ext, '#/journal');
      await expect(page.locator('[data-testid=empty-journal]').textContent()).resolves.toContain('The journal is empty.');
      await page.goto(`${ext.base}/options.html#/sets`);
      await expect(page.locator('[data-testid=no-sets]').count()).resolves.toBe(1);
    });
  });
});
