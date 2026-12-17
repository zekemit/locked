import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';
import { until, type Ext } from '../harness/ext.ts';
import { HUB_ORIGIN, mountHub } from '../harness/hub.ts';
import type { Sites } from '../harness/sites.ts';
import { blockHosts, gateRe, mkSet, addRule } from '../s3/kit.ts';
import { seedStats } from '../s7/kit.ts';

export type Theme = 'light' | 'dark';
export interface Surface {
  readonly id: string;
  readonly group: 'popup' | 'gate' | 'options' | 'hub';
  /** Opens the surface in its final state, ready to be inspected. The caller closes the page. */
  open(): Promise<Page>;
}

const require_ = createRequire(import.meta.url);
export const AXE_SOURCE = readFileSync(require_.resolve('axe-core/axe.min.js'), 'utf8');

export interface Axe { violations: Array<{ id: string; impact: string | null; help: string; nodes: Array<{ target: unknown; html: string }> }> }

/** axe-core, injected through the protocol (not a script tag), so the hub's strict CSP cannot stop it. */
export async function runAxe(page: Page): Promise<Axe> {
  await page.evaluate(AXE_SOURCE);
  return page.evaluate(async () => {
    const r = await (globalThis as any).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
    return { violations: r.violations.map((v: any) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map((n: any) => ({ target: n.target, html: String(n.html).slice(0, 160) })) })) };
  });
}

export const SET = { coolingOffSec: 3, requireOverrideReason: true, minReasonLength: 12, maxOverrideDurationMin: 15 };

/** Prepares one profile with everything the surfaces need: a block, an allowance, 90 days of history and the hub mounted. */
export async function prepare(ext: Ext, theme: Theme): Promise<void> {
  await mountHub(ext.context);
  await blockHosts(ext, ['news.test'], { name: 'Deep Work', ...SET });
  const lim = await mkSet(ext, { name: 'Daily limit', mode: 'daily_allowance', dailyAllowanceSec: 1800, coolingOffSec: 15 });
  await addRule(ext, lim, 'video.test');
  await seedStats(ext, 90);
  await ext.command({ t: 'prefs.set', v: 1, prefs: { theme, onboardingDone: true } });
}

export function surfaces(ext: Ext, sites: Sites, theme: Theme): Surface[] {
  const popup = (tab: string, id: string): Surface => ({
    id: `popup:${id}`,
    group: 'popup',
    async open() {
      const page = await ext.context.newPage();
      await page.setViewportSize({ width: 360, height: 276 });
      await page.goto(`${ext.base}/popup.html#tab=${tab === 'none' ? 'none' : encodeURIComponent(tab)}`);
      await page.waitForSelector('[data-testid=popup]:not([data-state=loading])');
      return page;
    },
  });
  const gate = (id: string, drive: (p: Page) => Promise<void>): Surface => ({
    id: `gate:${id}`,
    group: 'gate',
    async open() {
      const page = await ext.context.newPage();
      await page.setViewportSize({ width: 800, height: 700 });
      await page.goto(sites.url('news.test', '/story')).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()), { label: 'gate' });
      await page.waitForSelector('[data-testid=gate-view]');
      await drive(page);
      return page;
    },
  });
  const options = (hash: string): Surface => ({
    id: `options:${hash}`,
    group: 'options',
    async open() {
      const page = await ext.context.newPage();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${ext.base}/options.html#/${hash}`);
      await page.waitForSelector('[data-testid=options]');
      await page.waitForTimeout(250);
      return page;
    },
  });
  const hub = (path: string, ready: string): Surface => ({
    id: `hub:${path}`,
    group: 'hub',
    async open() {
      const page = await ext.context.newPage();
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${HUB_ORIGIN}${path}`);
      await page.waitForSelector(ready);
      if (path === '/') await page.waitForSelector('[data-testid=detection][data-state=installed]');
      await page.waitForTimeout(250);
      return page;
    },
  });
  const openForm = async (p: Page): Promise<void> => {
    await p.waitForSelector('[data-testid=open-override]', { timeout: 15000 });
    await p.locator('[data-testid=open-override]').click();
    await p.waitForSelector('[data-testid=override-form]');
  };
  return [
    popup('none', 'restricted'),
    popup('https://locked.innocloud.net/', 'protected'),
    popup('http://intranet/', 'unblockable'),
    popup('https://example.test/', 'ready'),
    popup('https://news.test/story', 'blocked'),
    popup('https://video.test/', 'allowance'),
    gate('cooling', async () => undefined),
    gate('ready', async (p) => void (await p.waitForSelector('[data-testid=open-override]', { timeout: 15000 }))),
    gate('invalid', async (p) => {
      await openForm(p);
      const reason = p.getByRole('textbox');
      await reason.fill('too short');
      await reason.blur();
      await p.getByText(/Write at least/).waitFor();
    }),
    options('overview'),
    options('sets'),
    options('journal'),
    options('settings'),
    options('welcome'),
    options('propose/deep-work'),
    hub('/', '[data-testid=gate-demo]'),
    hub('/presets', '[data-testid=preset-rows]'),
    hub('/insights', '[data-testid=insights-ready]'),
    hub('/privacy', 'h1'),
    hub('/no/such/page', '[data-testid=not-found]'),
  ];
}

/** An active override leaves the gate in its "already allowed" state: the fourth gate state, "granted". */
export async function grantedGate(ext: Ext, sites: Sites): Promise<Page> {
  const sender = { tabId: 4343, incognito: false };
  const g = await ext.evalSw(async (snd) => (await (globalThis as any).__lockedTest.engine.command({ t: 'gate.open', v: 1, originalUrl: 'http://news.test/story' }, snd)).data, sender);
  await new Promise((r) => setTimeout(r, Math.max(0, g.coolingEndsAt - Date.now()) + 400));
  const err = await ext.evalSw(
    async (a: { snd: unknown; key: string }) => {
      const o = await (globalThis as any).__lockedTest.engine.command({ t: 'override.request', v: 1, gateKey: a.key, category: 'quick_lookup', reason: 'Checking the release notes.', durationMin: 5 }, a.snd);
      return o.ok ? null : JSON.stringify(o.error);
    },
    { snd: sender, key: g.gateKey as string },
  );
  if (err) throw new Error(`override.request failed: ${err}`);
  const page = await ext.context.newPage();
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto(`${ext.base}/blocked.html#${sites.url('news.test', '/story')}`);
  await page.waitForSelector('[data-testid=gate-view]');
  return page;
}
