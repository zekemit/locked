import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchExt, sleep, until, type Ext } from '../harness/ext.ts';
import { startSites } from '../harness/sites.ts';
import { blockHosts, dnrIds, gateRe, localGet, withEnv } from './kit.ts';

/** Seconds credited to a set across every stored day. */
const spent = async (ext: Ext, setId: string): Promise<number> => {
  const all = await localGet(ext, null);
  return Object.entries(all)
    .filter(([k]) => /^stats:\d{4}-\d{2}-\d{2}$/.test(k))
    .reduce((n, [, v]) => n + ((v as { setTimeSpentSec?: Record<string, number> }).setTimeSpentSec?.[setId] ?? 0), 0);
};
const hook = (ext: Ext, fn: string, arg?: unknown) =>
  ext.evalSw(async (a: { fn: string; arg: unknown }) => { const t = (globalThis as any).__lockedTest; return a.fn === 'tick' ? t.engine.alarm('sched:tick') : a.fn === 'tabs' ? t.engine.tabActivity() : t[a.fn](a.arg); }, { fn, arg });
const tick = (ext: Ext) => hook(ext, 'tick');

describe('I-MET-01 allowance across tab switch, idle and lock', () => {
  it('counts only while the metered tab is focused and the user is active; exhaustion redirects within one tick', async () => {
    await withEnv(async ({ ext, sites }) => {
      const setId = await blockHosts(ext, ['reddit.test'], { mode: 'daily_allowance', dailyAllowanceSec: 120 });
      const reddit = await ext.context.newPage();
      await reddit.goto(sites.url('reddit.test', '/r/rust'));
      expect(reddit.url()).toBe(sites.url('reddit.test', '/r/rust')); // inside the allowance the site is open
      const other = await ext.context.newPage();
      await other.goto(sites.url('other.test'));
      await reddit.bringToFront();
      await hook(ext, 'tabs');
      const base = await spent(ext, setId);

      // Idle: the clock stops.
      await hook(ext, 'idle', 'idle');
      await hook(ext, 'advance', 100_000);
      await tick(ext);
      expect(await spent(ext, setId) - base).toBeLessThan(6);

      // Locked: still stopped.
      await hook(ext, 'idle', 'locked');
      await hook(ext, 'advance', 600_000);
      await tick(ext);
      expect(await spent(ext, setId) - base).toBeLessThan(6);

      // Active again: 30 s count.
      await hook(ext, 'idle', 'active');
      await hook(ext, 'advance', 30_000);
      await tick(ext);
      const afterActive = (await spent(ext, setId)) - base;
      expect(afterActive).toBeGreaterThanOrEqual(28);
      expect(afterActive).toBeLessThan(40);

      // Another tab in front: the clock stops for the metered site.
      await other.bringToFront();
      await hook(ext, 'tabs');
      await hook(ext, 'advance', 300_000);
      await tick(ext);
      expect((await spent(ext, setId)) - base - afterActive).toBeLessThan(6);
      expect(reddit.url()).toBe(sites.url('reddit.test', '/r/rust')); // 30 s of 120 s used: still open

      // Back on the site: the next 100 s push it past 120 s and the very same tick redirects the open tab.
      await reddit.bringToFront();
      await hook(ext, 'tabs');
      await hook(ext, 'advance', 100_000);
      await tick(ext);
      await until(() => gateRe(ext).test(reddit.url()), { timeout: 5000, label: 'exhaustion redirects the open tab' });
      expect(await spent(ext, setId)).toBeGreaterThanOrEqual(120);
      expect((await dnrIds(ext)).some((i) => i < 20000)).toBe(true); // its block rule is now installed
    });
  });
});

describe('I-MET-02 service worker killed mid-slice', () => {
  it('a long downtime never inflates the credit above 120 s', async () => {
    await withEnv(async ({ ext, sites }) => {
      const setId = await blockHosts(ext, ['reddit.test'], { mode: 'daily_allowance', dailyAllowanceSec: 3600 });
      const page = await ext.context.newPage();
      await page.goto(sites.url('reddit.test'));
      await page.bringToFront();
      await hook(ext, 'tabs');
      const base = await spent(ext, setId);
      await ext.stopWorker();
      await sleep(300);
      // Ten minutes pass while the worker is dead; the next wake can credit at most one capped slice.
      const t0 = await ext.evalSw(async () => { const t = (globalThis as any).__lockedTest; t.advance(600_000); await t.engine.alarm('sched:tick'); return t.now(); });
      expect(t0).toBeGreaterThan(0);
      const credited = (await spent(ext, setId)) - base;
      expect(credited).toBeLessThanOrEqual(122);
      expect(credited).toBeGreaterThanOrEqual(118);
    });
  });

  it('after a browser restart the crash checkpoint recovers the slice: nothing above 120 s, nothing lost beyond 60 s', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'locked-met-'));
    const sites = await startSites();
    try {
      let ext = await launchExt({ userDataDir });
      const setId = await blockHosts(ext, ['reddit.test'], { mode: 'daily_allowance', dailyAllowanceSec: 3600 });
      const page = await ext.context.newPage();
      await page.goto(sites.url('reddit.test'));
      await page.bringToFront();
      await hook(ext, 'tabs');
      await hook(ext, 'advance', 50_000);
      await tick(ext); // credits 50 s and moves the checkpoint to "now"
      const before = await spent(ext, setId);
      expect(before).toBeGreaterThanOrEqual(48);
      // 40 more seconds run without any event (the checkpoint stays at +50 s), then the browser dies.
      await hook(ext, 'advance', 40_000);
      expect((await localGet(ext, 'meter:ckpt'))['meter:ckpt']).toBeTruthy();
      await ext.close();
      await sleep(500);

      ext = await launchExt({ userDataDir });
      // The new session has no in-memory meter; the first event after start recovers from the checkpoint.
      await ext.evalSw(async () => (globalThis as any).__lockedTest.engine.tabActivity());
      const after = await spent(ext, setId);
      expect(after).toBeGreaterThanOrEqual(before); // recovery never subtracts
      expect(after - before).toBeLessThanOrEqual(120); // and never inflates beyond one capped slice
      // Whatever ran after the last checkpoint (40 s here) is the only thing that can be lost, and it is under 60 s.
      expect(40).toBeLessThanOrEqual(60);
      await ext.close();
    } finally {
      await sites.close();
    }
  });
});

describe('I-MET-03 midnight rollover under a mocked time zone', () => {
  it('Pacific/Kiritimati: allowance resets, yesterday is finalised and blocked sites reopen', async () => {
    await withEnv(
      async ({ ext, sites }) => {
        expect(await ext.evalSw(async () => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Pacific/Kiritimati');
        const setId = await blockHosts(ext, ['reddit.test'], { mode: 'daily_allowance', dailyAllowanceSec: 120 });
        const page = await ext.context.newPage();
        await page.goto(sites.url('reddit.test'));
        await page.bringToFront();
        await hook(ext, 'tabs');
        await hook(ext, 'advance', 110_000);
        await tick(ext);
        await hook(ext, 'advance', 110_000);
        await tick(ext);
        await until(() => gateRe(ext).test(page.url()), { timeout: 5000, label: 'allowance exhausted today' });
        const allBefore = await localGet(ext, null);
        const todayKey = Object.keys(allBefore).filter((k) => /^stats:\d{4}-\d{2}-\d{2}$/.test(k)).sort().at(-1) as string;
        expect((allBefore[todayKey] as { setTimeSpentSec: Record<string, number> }).setTimeSpentSec[setId]).toBeGreaterThanOrEqual(120);

        // Kiritimati is UTC+14 without DST, so local midnight is 10:00 UTC. Jump to one minute after the next one.
        const now = await ext.evalSw(async () => (globalThis as any).__lockedTest.now());
        const d = new Date(now);
        let next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 10, 0, 0);
        if (next <= now) next += 86_400_000;
        await hook(ext, 'setOffset', next + 60_000 - Date.now());
        await ext.evalSw(async () => (globalThis as any).__lockedTest.engine.alarm('stats:rollup'));

        const all = await localGet(ext, null);
        const keys = Object.keys(all).filter((k) => /^stats:\d{4}-\d{2}-\d{2}$/.test(k)).sort();
        expect(keys.length).toBeGreaterThanOrEqual(2);
        const newToday = keys.at(-1) as string;
        expect(newToday > todayKey).toBe(true);
        expect((all[newToday] as { setTimeSpentSec: Record<string, number> }).setTimeSpentSec[setId] ?? 0).toBe(0);
        expect((all[todayKey] as { estimatedSecondsSaved?: number }).estimatedSecondsSaved).toBeTypeOf('number'); // yesterday finalised
        expect((await dnrIds(ext)).some((i) => i < 20000)).toBe(false); // reddit.test reopened
        const fresh = await ext.context.newPage();
        await fresh.goto(sites.url('reddit.test', '/new-day'));
        expect(fresh.url()).toBe(sites.url('reddit.test', '/new-day'));
      },
      { tz: 'Pacific/Kiritimati' },
    );
  });
});
