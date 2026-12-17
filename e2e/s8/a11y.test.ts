import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { launchPlain, mountHub } from '../harness/hub.ts';
import { withEnv } from '../s3/kit.ts';
import { grantedGate, prepare, runAxe, surfaces, type Theme } from './surfaces.ts';

const THEMES: Theme[] = ['light', 'dark'];

describe('V-A11Y-01 axe-core sweep', () => {
  it('is armed: a page with a known defect is reported, so a clean sweep means something', async () => {
    const b = await launchPlain();
    try {
      const page = await b.context.newPage();
      await page.setContent('<!doctype html><html lang="en"><title>t</title><main><img src="x.png"><button></button></main>');
      const ids = (await runAxe(page)).violations.filter((v) => v.impact === 'critical').map((v) => v.id);
      expect(ids).toEqual(expect.arrayContaining(['image-alt', 'button-name']));
    } finally {
      await b.close();
    }
  });

  for (const theme of THEMES) {
    it(`no serious or critical violation on the popup (7 states), the gate (4 states), the dashboard (6 pages) and the hub (5 routes), ${theme}`, async () => {
      await withEnv(async ({ ext, sites }) => {
        await prepare(ext, theme);
        const failures: string[] = [];
        let n = 0;
        const check = async (id: string, page: Page): Promise<void> => {
          const r = await runAxe(page);
          n += 1;
          for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) failures.push(`${theme} ${id}: ${v.id} (${v.impact}) ${v.help} :: ${JSON.stringify(v.nodes[0])}`);
          await page.close();
        };
        for (const s of surfaces(ext, sites, theme)) await check(s.id, await s.open());
        await check('gate:granted', await grantedGate(ext, sites));
        expect(n).toBe(21);
        expect(failures).toEqual([]);
      });
    });
  }

  it('the hub is clean in every detection state too (not installed, outdated, unsupported)', async () => {
    for (const mode of ['not_installed', 'outdated', 'unsupported'] as const) {
      const b = await launchPlain(mode === 'unsupported' ? 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0' : undefined);
      try {
        await mountHub(b.context);
        if (mode === 'unsupported') await b.context.addInitScript(() => Object.defineProperty(navigator, 'userAgentData', { get: () => undefined }));
        if (mode === 'outdated') await b.context.addInitScript(() => void ((globalThis as any).chrome = { runtime: { sendMessage: (_i: string, _m: unknown, cb: (r: unknown) => void) => cb({ ok: false, protocol: 1, error: { code: 'INVALID_INPUT', message: 'old' } }) } }));
        for (const scheme of THEMES) {
          const page = await b.context.newPage();
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto('https://locked.innocloud.net/');
          await page.waitForSelector(`[data-testid=detection][data-state=${mode}]`);
          const bad = (await runAxe(page)).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
          expect(bad, `${mode} ${scheme}`).toEqual([]);
          await page.close();
        }
      } finally {
        await b.close();
      }
    }
  });
});
