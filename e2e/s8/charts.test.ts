import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withEnv } from '../s3/kit.ts';
import { prepare, surfaces } from './surfaces.ts';

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

describe('V-CHT-01 render budget inside Chromium', () => {
  it('switching the dashboard to 90 days of data costs at most 16 ms of render work (script + style + layout, median of 6 switches)', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const page = await surfaces(ext, sites, 'light').find((s) => s.id === 'options:overview')!.open();
      await page.locator('[data-testid=chart-heatmap]').waitFor();
      const cdp = await ext.context.newCDPSession(page);
      await cdp.send('Performance.enable');
      const read = async (): Promise<Record<string, number>> => {
        const { metrics } = await cdp.send('Performance.getMetrics');
        return Object.fromEntries(metrics.map((m) => [m.name, m.value * 1000]));
      };
      const busy = async (): Promise<number> => (await read()).TaskDuration!;
      const parts: Record<string, number[]> = { ScriptDuration: [], LayoutDuration: [], RecalcStyleDuration: [] };
      const costs: number[] = [];
      for (let i = 0; i < 12; i++) {
        const to = i % 2 === 0 ? '90 days' : '30 days';
        await page.waitForTimeout(250); // quiet before measuring
        const before = await read();
        await page.getByRole('radio', { name: to }).click();
        await page.waitForTimeout(250);
        const after = await read();
        if (to === '90 days') {
          costs.push(after.TaskDuration! - before.TaskDuration!);
          for (const k of Object.keys(parts)) parts[k]!.push(after[k]! - before[k]!);
        }
      }
      void busy;
      // Render work = scripting (React render) + style recalculation + layout. The whole-task time also holds paint, compositing and the click itself; it is reported, not gated.
      const work = costs.map((_, i) => parts.ScriptDuration![i]! + parts.LayoutDuration![i]! + parts.RecalcStyleDuration![i]!);
      const med = median(work);
      mkdirSync(resolve(import.meta.dirname, '../results'), { recursive: true });
      writeFileSync(resolve(import.meta.dirname, '../results/s8-chart-render.json'), JSON.stringify({ switches: costs.length, renderWorkMedianMs: +med.toFixed(1), renderWorkMaxMs: +Math.max(...work).toFixed(1), wholeTaskMedianMs: +median(costs).toFixed(1), note: '90-day range switch on the dashboard, headless Chrome, CDP Performance metrics' }, null, 2));
      const svgs = await page.locator('figure svg').count();
      expect(svgs, 'the charts are on screen').toBeGreaterThanOrEqual(4);
      expect(await page.locator('[data-testid=chart-heatmap] rect').count(), 'the heatmap drew its cells').toBeGreaterThan(100);
      expect(med, `median render work ${med.toFixed(1)} ms of ${work.map((c) => c.toFixed(1)).join(', ')}`).toBeLessThanOrEqual(16);
    });
  });
});
