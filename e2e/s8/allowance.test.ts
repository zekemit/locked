import { describe, expect, it } from 'vitest';
import { addRule, mkSet, snapshot, withEnv } from '../s3/kit.ts';

const todayKey = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

describe('popup allowance pill (S4 carry-over from Batch C)', () => {
  it('a tab on a daily-allowance site shows how much of today is left, from the engine, and the pill is absent elsewhere', async () => {
    await withEnv(async ({ ext }) => {
      const id = await mkSet(ext, { name: 'Daily limit', mode: 'daily_allowance', dailyAllowanceSec: 1800, coolingOffSec: 15 });
      await addRule(ext, id, 'video.test');
      await ext.evalSw(
        async (a: { key: string; id: string }) => {
          const t = (globalThis as any).__lockedTest;
          const rec = { dateKey: a.key, blockedAttempts: 0, estimatedSecondsSaved: 0, overrideCount: 0, overrideMinutesGranted: 0, hourlyBlocks: Array.from({ length: 24 }, () => 0), domainBlocks: {}, domainTimeSpentSec: {}, setTimeSpentSec: { [a.id]: 1500 }, overrideCategoryCounts: {} };
          await t.ports.storage.set('local', { [`stats:${a.key}`]: rec });
          await t.engine.reconcile('seed');
        },
        { key: todayKey(), id },
      );
      const snap = await snapshot(ext);
      expect(snap.sets[0].usedTodaySec).toBe(1500);

      const open = async (url: string) => {
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 360, height: 276 });
        await page.goto(`${ext.base}/popup.html#tab=${encodeURIComponent(url)}`);
        await page.waitForSelector('[data-testid=popup]:not([data-state=loading])');
        return page;
      };

      const on = await open('http://video.test/clip');
      const pill = on.locator('[data-testid=allowance-pill]');
      await pill.waitFor();
      expect((await pill.textContent())?.trim()).toBe('5m left');
      expect(await on.getByText('Daily limit').count(), 'the set is named').toBeGreaterThan(0);
      await on.close();

      const off = await open('http://example.test/');
      await off.waitForSelector('[data-testid=popup]');
      expect(await off.locator('[data-testid=allowance-pill]').count()).toBe(0);
      await off.close();

      // Use up the rest of today: the engine reports no time left and the pill says so.
      await ext.evalSw(
        async (a: { key: string; id: string }) => {
          const t = (globalThis as any).__lockedTest;
          const cur = (await t.ports.storage.get('local', `stats:${a.key}`))[`stats:${a.key}`];
          await t.ports.storage.set('local', { [`stats:${a.key}`]: { ...cur, setTimeSpentSec: { [a.id]: 1790 } } });
          await t.engine.reconcile('seed');
        },
        { key: todayKey(), id },
      );
      const near = await open('http://video.test/clip');
      await near.locator('[data-testid=allowance-pill]').waitFor();
      expect((await near.locator('[data-testid=allowance-pill]').textContent())?.trim()).toBe('10s left');
      await near.close();
    });
  });
});
