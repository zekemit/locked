import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { HUB_ORIGIN } from '../harness/hub.ts';
import { withEnv } from './../s3/kit.ts';
import { prepare, surfaces, type Surface } from './surfaces.ts';

const pick = (all: Surface[], id: string): Surface => {
  const s = all.find((x) => x.id === id);
  if (!s) throw new Error(`no surface ${id}`);
  return s;
};

/** Properties an animation or transition may touch: compositor-only (V-MOT-02). */
const COMPOSITOR = new Set(['transform', 'opacity']);
const KEYFRAME_META = new Set(['offset', 'computedOffset', 'easing', 'composite']);

/** Installs a 16 ms sampler in the page that records which properties running animations and transitions touch. */
const SAMPLER = `(() => {
  const seen = new Set(); const infinite = new Set();
  const sample = () => {
    for (const a of document.getAnimations({ subtree: true })) {
      const e = a.effect; if (!e) continue;
      if (a.transitionProperty) seen.add(a.transitionProperty);
      for (const k of e.getKeyframes()) for (const p of Object.keys(k)) if (!${JSON.stringify([...KEYFRAME_META])}.includes(p)) seen.add(p);
      if (e.getComputedTiming().iterations === Infinity) infinite.add(a.animationName || a.transitionProperty || 'anonymous');
    }
  };
  const id = setInterval(sample, 16);
  window.__motion = { stop() { clearInterval(id); sample(); return { props: [...seen], infinite: [...infinite] }; } };
})()`;

async function exercise(page: Page): Promise<void> {
  const targets = page.locator('button:visible, [role=radio]:visible, [role=switch]:visible, a:visible, summary:visible');
  const n = Math.min(await targets.count(), 14);
  for (let i = 0; i < n; i++) {
    const t = targets.nth(i);
    await t.hover({ timeout: 2000 }).catch(() => undefined);
    await t.focus({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(40);
  }
}

describe('V-MOT-01 reduced-motion parity', () => {
  it('under reduce: no infinite animation, no decorative style writes, and the ring still counts down in 1 s steps; without reduce the breathing ring is the only infinite one', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const all = surfaces(ext, sites, 'light');
      const cooling = pick(all, 'gate:cooling');

      // Baseline: with motion allowed the ring breathes, so the "no infinite animation" assertion below can fail.
      const live = await cooling.open();
      await live.waitForSelector('[data-testid=cooling-ring]');
      await live.evaluate(SAMPLER);
      await live.waitForTimeout(400);
      const base = await live.evaluate(() => (window as any).__motion.stop());
      expect(base.infinite, 'the breathing ring exists when motion is allowed').toContain('lk-breathe');
      await live.close();

      const page = await cooling.open();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.reload();
      await page.waitForSelector('[data-testid=cooling-ring]');
      await page.evaluate(SAMPLER);
      await page.evaluate(() => {
        const w = window as any;
        w.__styleWrites = 0;
        new MutationObserver((m) => { for (const r of m) if (r.attributeName === 'style') w.__styleWrites++; }).observe(document.body, { attributes: true, attributeFilter: ['style'], subtree: true });
      });
      const seen: number[] = [];
      const t0 = Date.now();
      while (Date.now() - t0 < 2600) {
        const v = await page.locator('[data-testid=cooling-ring]').getAttribute('data-remaining');
        if (v !== null && seen[seen.length - 1] !== Number(v)) seen.push(Number(v));
        await page.waitForTimeout(100);
      }
      const res = await page.evaluate(() => (window as any).__motion.stop());
      const writes = await page.evaluate(() => (window as any).__styleWrites);
      expect(res.infinite).toEqual([]);
      expect(await page.locator('.lk-ring--breathing').count()).toBe(0);
      expect(writes, 'no inline style mutations while the ring runs').toBe(0);
      expect(seen.length, `ring values ${seen.join(',')}`).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < seen.length; i++) expect(seen[i - 1]! - seen[i]!, 'whole 1 s steps').toBe(1);
      await page.close();
    });
  });
});

describe('V-MOT-02 compositor-only animation', () => {
  it('every animation and transition that runs on popup, gate, options and hub touches only transform or opacity', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const all = surfaces(ext, sites, 'light');
      const touched = new Map<string, string[]>();
      for (const id of ['popup:ready', 'popup:blocked', 'gate:cooling', 'gate:ready', 'options:sets', 'options:settings', 'hub:/', 'hub:/presets']) {
        const page = await pick(all, id).open();
        await page.evaluate(SAMPLER);
        await exercise(page);
        if (id === 'popup:ready') await page.getByRole('radio', { name: 'Focus' }).click();
        if (id === 'hub:/') await page.getByRole('radio').first().click().catch(() => undefined);
        await page.waitForTimeout(350);
        const r = await page.evaluate(() => (window as any).__motion.stop());
        touched.set(id, r.props);
        await page.close();
      }
      const bad = [...touched].flatMap(([id, props]) => props.filter((p) => !COMPOSITOR.has(p)).map((p) => `${id}: ${p}`));
      expect(bad).toEqual([]);
      const total = [...touched.values()].flat();
      expect(total, 'the sampler saw real motion, not an empty page').toEqual(expect.arrayContaining(['transform', 'opacity']));
    });
  });
});

describe('V-TYP-01 fonts and numerals', () => {
  it('loads only self-hosted Geist and Geist Mono, never from another origin, and [data-metric] is tabular-nums', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const all = surfaces(ext, sites, 'light');
      const fontReq: string[] = [];
      ext.context.on('request', (r) => { if (r.resourceType() === 'font') fontReq.push(r.url()); });
      let metricCount = 0;
      const problems: string[] = [];
      for (const id of ['popup:ready', 'popup:allowance', 'gate:cooling', 'options:overview', 'options:settings', 'hub:/', 'hub:/insights']) {
        const page = await pick(all, id).open();
        await page.evaluate(() => document.fonts.ready);
        const info = await page.evaluate(() => {
          const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, ''));
          const metrics = [...document.querySelectorAll('[data-metric]')].map((m) => getComputedStyle(m).fontVariantNumeric);
          const body = getComputedStyle(document.body).fontFamily;
          return { loaded, metrics, body };
        });
        if (!/Geist/.test(info.body)) problems.push(`${id}: body font is ${info.body}`);
        for (const f of info.loaded) if (!['Geist', 'Geist Mono'].includes(f)) problems.push(`${id}: font ${f} loaded`);
        for (const m of info.metrics) if (!m.includes('tabular-nums')) problems.push(`${id}: [data-metric] is ${m}`);
        metricCount += info.metrics.length;
        await page.close();
      }
      expect(problems).toEqual([]);
      expect(metricCount, 'there are metrics to check').toBeGreaterThan(5);
      expect(fontReq.length, 'fonts were requested at all').toBeGreaterThan(0);
      for (const u of fontReq) expect(u.startsWith(`${ext.base}/`) || u.startsWith(`${HUB_ORIGIN}/`), `font ${u} is self-hosted`).toBe(true);
      expect(fontReq.every((u) => /Geist(Mono)?|geist/i.test(u) && /\.woff2(\?|$)/.test(u)), fontReq.join('\n')).toBe(true);
    });
  });
});

describe('I-PRV-01 zero external requests from extension pages', () => {
  it('every request made from a popup, gate or options page goes to the extension origin; the hub only talks to itself', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'dark');
      const all = surfaces(ext, sites, 'dark');
      const leaks: string[] = [];
      let fromExtension = 0;
      let fromHub = 0;
      const siteHost = /(^|\.)news\.test$/;
      ext.context.on('request', (r) => {
        const u = r.url();
        if (/^(data|blob|about|chrome-extension-internal):/.test(u)) return;
        const frame = (() => { try { return r.frame()?.url() ?? ''; } catch { return ''; } })();
        const own = (base: string): boolean => u.startsWith(`${base}/`);
        if (r.isNavigationRequest() && /^https?:/.test(u) && siteHost.test(new URL(u).hostname)) return; // the user's own navigation to a blocked site
        if (frame.startsWith(ext.base)) {
          fromExtension++;
          if (!own(ext.base)) leaks.push(`extension page requested ${u}`);
        } else if (frame.startsWith(HUB_ORIGIN)) {
          fromHub++;
          if (!own(HUB_ORIGIN)) leaks.push(`hub requested ${u}`);
        }
      });
      for (const s of all) {
        const page = await s.open();
        await exercise(page);
        await page.close();
      }
      expect(fromExtension, 'requests were observed from extension pages').toBeGreaterThan(30);
      expect(fromHub, 'requests were observed from the hub').toBeGreaterThan(10);
      expect(leaks).toEqual([]);
    });
  });
});
