import type { Page } from 'playwright-core';
import type { Ext } from '../harness/ext.ts';
import { HUB_ORIGIN, mountHub } from '../harness/hub.ts';

const dateKeyDaysAgo = (n: number): string => {
  const d = new Date(Date.now() - n * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Plausible recent activity, written straight into storage from the worker. Domains are deliberately recognisable. */
export async function seedStats(ext: Ext, days = 14): Promise<void> {
  const rows = Array.from({ length: days }, (_, i) => ({
    dateKey: dateKeyDaysAgo(i),
    blockedAttempts: 6 + (i % 4),
    estimatedSecondsSaved: 900 + i * 60,
    overrideCount: i % 3 === 0 ? 1 : 0,
    overrideMinutesGranted: i % 3 === 0 ? 5 : 0,
    hourlyBlocks: Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 11 ? 2 : h === 15 ? 1 : 0)).map((n) => n + (i % 2 === 0 && n > 0 ? 1 : 0)),
    domainBlocks: { 'secret-news.test': 4, 'private-video.test': 2 },
    domainTimeSpentSec: {},
    setTimeSpentSec: {},
    overrideCategoryCounts: i % 3 === 0 ? { quick_lookup: 1 } : {},
  }));
  await ext.evalSw(async (list) => {
    const t = (globalThis as any).__lockedTest;
    await t.ports.storage.set('local', Object.fromEntries((list as any[]).map((r) => [`stats:${r.dateKey}`, r])));
  }, rows);
}

/** Sends one message to the extension from a page on the hub origin, exactly as the hub's own client does. */
export function sendFrom(page: Page, extId: string, msg: unknown): Promise<any> {
  return page.evaluate(
    ([id, m]) =>
      new Promise((resolve) => {
        const c = (globalThis as any).chrome;
        if (!c?.runtime?.sendMessage) return resolve({ unavailable: true });
        c.runtime.sendMessage(id, m, (r: unknown) => resolve(r ?? { lastError: c.runtime.lastError?.message ?? 'no response' }));
      }),
    [extId, msg] as const,
  );
}

/** The bare hub-origin page that carries no app, so the hub's own detection ping does not count against the rate limit. */
export async function blankHubPage(ext: Ext): Promise<Page> {
  const page = await ext.context.newPage();
  await page.goto(`${HUB_ORIGIN}/__test/blank.html`);
  return page;
}

export async function withHub(ext: Ext): Promise<void> {
  await mountHub(ext.context);
}
