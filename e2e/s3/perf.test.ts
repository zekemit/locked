import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localGet, mkSet, seedRules, snapshot, withEnv } from './kit.ts';

const pct = (xs: number[], p: number): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] as number; };

describe('S-09 cold-start reconcile latency (real reconcileLocked, 500 rules, 3 sets)', () => {
  it('p95 stays inside the 50 ms budget for an unchanged state and under 250 ms for a full rebuild', async () => {
    await withEnv(async ({ ext }) => {
      const hosts = Array.from({ length: 500 }, (_, i) => `site${String(i).padStart(3, '0')}.example`);
      const parts = [hosts.slice(0, 167), hosts.slice(167, 334), hosts.slice(334)];
      for (const [i, part] of parts.entries()) await seedRules(ext, await mkSet(ext, { name: `Set ${i}` }), part);
      const rules = await ext.evalSw(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length);

      const noop: number[] = [];
      const rebuild: number[] = [];
      for (let i = 0; i < 12; i++) {
        await ext.stopWorker();
        await snapshot(ext); // the first event after a stop
        const r = (await localGet(ext, 'engine:lastReconcile'))['engine:lastReconcile'];
        noop.push(r.durationMs);
      }
      for (let i = 0; i < 12; i++) {
        await ext.evalSw(async () => { const ids = (await chrome.declarativeNetRequest.getDynamicRules()).map((x) => x.id); await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids }); });
        await ext.stopWorker();
        await snapshot(ext);
        const r = (await localGet(ext, 'engine:lastReconcile'))['engine:lastReconcile'];
        expect(r.changed).toBe(true);
        rebuild.push(r.durationMs);
      }
      const out = {
        chrome: '158', hosts: 500, sets: 3, dynamicRules: rules,
        unchanged: { n: noop.length, p50: pct(noop, 50), p95: pct(noop, 95), max: Math.max(...noop) },
        rebuild: { n: rebuild.length, p50: pct(rebuild, 50), p95: pct(rebuild, 95), max: Math.max(...rebuild) },
      };
      mkdirSync(join(import.meta.dirname, '../results'), { recursive: true });
      writeFileSync(join(import.meta.dirname, '../results/s3-s09.json'), JSON.stringify(out, null, 2));
      console.log(JSON.stringify(out));
      expect(out.unchanged.p95).toBeLessThanOrEqual(50);
      expect(out.rebuild.p95).toBeLessThanOrEqual(250);
    });
  });
});
