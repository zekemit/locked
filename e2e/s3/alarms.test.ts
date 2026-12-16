import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchExt, sleep, until } from '../harness/ext.ts';
import { startSites } from '../harness/sites.ts';
import { alarmNames, blockHosts, mkSet, snapshot, withEnv } from './kit.ts';

describe('I-ALM-01 runtime alarm names', () => {
  it('every name is under 1,024 bytes and equals the plan', async () => {
    await withEnv(async ({ ext }) => {
      const setId = await mkSet(ext, { name: 'Focus', mode: 'focus_session', sessionEndsAt: Date.now() + 3_600_000 });
      await blockHosts(ext, ['reddit.test'], { mode: 'daily_allowance', dailyAllowanceSec: 600 });
      const names = await alarmNames(ext);
      for (const n of names) expect(new TextEncoder().encode(n).length, n).toBeLessThan(1024);
      expect(names).toEqual(expect.arrayContaining(['sched:tick', 'stats:rollup', `focus:${setId}`]));
      // The plan is the whole truth: nothing else is created and every name is one of our helpers' outputs.
      for (const n of names) expect(n, n).toMatch(/^(sched:tick|sched:next|stats:rollup|ovr:[A-Za-z0-9_-]{12}|alw:[A-Za-z0-9_-]{12}|focus:[A-Za-z0-9_-]{12})$/);
      expect(await snapshot(ext).then((s) => s.sets.length)).toBe(2);
    });
  });
});

describe('I-ALM-02 alarms cleared externally', () => {
  it('after chrome.alarms.clearAll from a page and a worker stop, the next wake recreates them', async () => {
    await withEnv(async ({ ext }) => {
      await mkSet(ext, { name: 'Focus', mode: 'focus_session', sessionEndsAt: Date.now() + 3_600_000 });
      const before = await alarmNames(ext);
      expect(before.length).toBeGreaterThanOrEqual(3);
      // clearAll from an extension page: the worker never sees it.
      const page = await ext.context.newPage();
      await page.goto(`${ext.base}/options.html`);
      expect(await page.evaluate(async () => { await chrome.alarms.clearAll(); return (await chrome.alarms.getAll()).length; })).toBe(0);
      await page.close();
      await ext.stopWorker();
      await ext.command({ t: 'state.snapshot', v: 1 });
      await until(async () => (await alarmNames(ext)).join() === before.join(), { timeout: 8000, label: 'alarms recreated on wake' });
    });
  });
});

describe('I-ALM-03 over-long name throws and is contained', () => {
  it('Chrome rejects with an Error, the adapter returns ok:false, the worker keeps serving commands', async () => {
    await withEnv(async ({ ext }) => {
      const long = 'x'.repeat(1100);
      const raw = await ext.evalSw(async (name: string) => {
        try {
          await chrome.alarms.create(name, { delayInMinutes: 1 });
          return { threw: false } as const;
        } catch (e) {
          return { threw: true, isError: e instanceof Error, isTypeError: e instanceof TypeError, message: String((e as Error).message) } as const;
        }
      }, long);
      expect(raw).toMatchObject({ threw: true, isError: true });
      expect((raw as { message: string }).message).toMatch(/1,?024/);
      const t = (n: string, fn: string) => ext.evalSw(async (a: { n: string; fn: string }) => (globalThis as any).__lockedTest[a.fn](a.n), { n, fn });
      const unchecked = await t(long, 'createAlarmUnchecked');
      expect(unchecked).toMatchObject({ ok: false });
      expect(String((unchecked as { error: string }).error)).toMatch(/1,?024/);
      const guarded = await t(long, 'createAlarm');
      expect(guarded).toMatchObject({ ok: false });
      const ok = await t('probe:fine', 'createAlarm');
      expect(ok).toEqual({ ok: true });
      expect((await ext.command({ t: 'state.snapshot', v: 1 })).ok).toBe(true); // still serving
      expect(await alarmNames(ext)).not.toContain(long);
    });
  });
});

describe('I-ALM-04 persistAcrossSessions', () => {
  it('every alarm is persistent and the periodic one keeps its phase across a browser restart', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'locked-alm-'));
    const sites = await startSites();
    try {
      let ext = await launchExt({ userDataDir });
      await blockHosts(ext, ['reddit.test']);
      const flags = await ext.evalSw(async () => (await chrome.alarms.getAll()).map((a) => [a.name, (a as any).persistAcrossSessions]));
      expect(flags.length).toBeGreaterThanOrEqual(2);
      for (const [name, persist] of flags) expect(persist, `${name} is persistent`).toBe(true);
      const tickBefore = await ext.evalSw(async () => (await chrome.alarms.get('sched:tick'))?.scheduledTime ?? 0);
      expect(tickBefore).toBeGreaterThan(0);
      await ext.close();
      await sleep(1500);

      ext = await launchExt({ userDataDir });
      await until(async () => (await alarmNames(ext)).includes('stats:rollup'), { label: 'alarms present after restart' });
      const tickAfter = await ext.evalSw(async () => (await chrome.alarms.get('sched:tick'))?.scheduledTime ?? 0);
      // Periodic one-minute alarm: the phase within the minute is preserved if the alarm was restored, not recreated.
      const phase = (n: number) => n % 60_000;
      const d = Math.abs(phase(tickAfter) - phase(tickBefore));
      expect(Math.min(d, 60_000 - d)).toBeLessThan(2000);
      await ext.close();
    } finally {
      await sites.close();
    }
  });
});
