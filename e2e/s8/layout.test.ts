import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import type { Ext } from '../harness/ext.ts';
import { seedStats } from '../s7/kit.ts';
import { withEnv } from '../s3/kit.ts';
import { prepare, surfaces, type Surface, type Theme } from './surfaces.ts';

const pick = (all: Surface[], id: string): Surface => {
  const s = all.find((x) => x.id === id);
  if (!s) throw new Error(`no surface ${id}`);
  return s;
};

/** Anything wider than the viewport that is not inside a container that scrolls on purpose. */
const OVERFLOW = `(() => {
  const vw = document.documentElement.clientWidth;
  const out = [];
  const scrolls = (n) => { for (let p = n.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return true; } return false; };
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if ((r.right > vw + 1 || r.left < -1) && !scrolls(el)) out.push(el.tagName.toLowerCase() + '.' + String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 40) + ' right=' + Math.round(r.right));
  }
  return { doc: document.documentElement.scrollWidth - vw, body: document.body.scrollWidth - vw, vw, offenders: out.slice(0, 5) };
})()`;

async function noHScroll(page: Page, label: string, problems: string[]): Promise<void> {
  const r = (await page.evaluate(OVERFLOW)) as { doc: number; body: number; vw: number; offenders: string[] };
  if (r.doc > 0 || r.body > 0) problems.push(`${label}: page is ${Math.max(r.doc, r.body)}px wider than the ${r.vw}px viewport`);
  for (const o of r.offenders) problems.push(`${label}: ${o}`);
}

describe('V-LAY-02 responsive', () => {
  it('options at 1280, 960 and 720 and the hub at 375, 768 and 1280 never scroll sideways, with 90 days of data on screen', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const all = surfaces(ext, sites, 'light');
      const problems: string[] = [];
      for (const id of ['options:overview', 'options:sets', 'options:journal', 'options:settings', 'options:welcome', 'options:propose/deep-work']) {
        const page = await pick(all, id).open();
        for (const w of [1280, 960, 720]) {
          await page.setViewportSize({ width: w, height: 800 });
          if (id === 'options:overview') await page.getByRole('radio', { name: '90 days' }).click().catch(() => undefined);
          await page.waitForTimeout(150);
          await noHScroll(page, `${id} @${w}`, problems);
        }
        await page.close();
      }
      for (const id of ['hub:/', 'hub:/presets', 'hub:/insights', 'hub:/privacy', 'hub:/no/such/page']) {
        const page = await pick(all, id).open();
        for (const w of [375, 768, 1280]) {
          await page.setViewportSize({ width: w, height: 800 });
          await page.waitForTimeout(150);
          await noHScroll(page, `${id} @${w}`, problems);
        }
        await page.close();
      }
      expect(problems).toEqual([]);
    });
  });
});

/** Runs in the page: how much of the first screen is painted with the accent, and which elements use it. */
const ACCENT = `(() => {
  const resolveColor = (v) => { const t = document.createElement('span'); t.style.color = 'var(' + v + ')'; document.body.append(t); const c = getComputedStyle(t).color; t.remove(); return c; };
  const accents = new Set(['--accent-signal', '--accent-signal-text', '--accent-signal-soft'].map(resolveColor));
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const area = (r) => Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
  let painted = 0; const users = [];
  for (const el of document.querySelectorAll('body, body *')) {
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (cs.visibility === 'hidden' || cs.display === 'none' || r.width === 0) continue;
    const via = [];
    if (accents.has(cs.backgroundColor)) { via.push('background'); painted += area(r); }
    if (cs.fill && accents.has(cs.fill) && el instanceof SVGElement) { via.push('fill'); painted += area(r); }
    if (el instanceof SVGElement && accents.has(cs.stroke)) { via.push('stroke'); painted += (parseFloat(cs.strokeWidth) || 1) * (r.width + r.height) * 2; }
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) if (parseFloat(cs['border' + side + 'Width']) > 0 && accents.has(cs['border' + side + 'Color'])) { via.push('border'); painted += 1 * (side === 'Top' || side === 'Bottom' ? r.width : r.height); break; }
    if (accents.has(cs.color) && el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) via.push('text');
    if (accents.has(cs.outlineColor) && parseFloat(cs.outlineWidth) > 0 && cs.outlineStyle !== 'none') via.push('outline');
    if (via.length) users.push({ via: via.join('+'), allowed: !!el.closest('.lk-pill--locked, .lk-ring'), what: el.tagName.toLowerCase() + '.' + String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 50) });
  }
  return { share: painted / (vw * vh), users };
})()`;

describe('V-ACC-01 accent budget', () => {
  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`${theme}: the accent appears only on the lock pill, its dot and the cooling-off ring, and fills at most 15% of any first screen`, async () => {
      await withEnv(async ({ ext, sites }) => {
        await prepare(ext, theme);
        const problems: string[] = [];
        let used = 0;
        let worst = 0;
        for (const s of surfaces(ext, sites, theme)) {
          const page = await s.open();
          const r = (await page.evaluate(ACCENT)) as { share: number; users: Array<{ via: string; allowed: boolean; what: string }> };
          worst = Math.max(worst, r.share);
          if (r.share > 0.15) problems.push(`${theme} ${s.id}: accent covers ${(r.share * 100).toFixed(1)}% of the fold`);
          for (const u of r.users) {
            used++;
            if (!u.allowed) problems.push(`${theme} ${s.id}: accent used by ${u.what} (${u.via})`);
          }
          await page.close();
        }
        const g = await (await import('./surfaces.ts')).grantedGate(ext, sites);
        const gr = (await g.evaluate(ACCENT)) as { share: number; users: Array<{ allowed: boolean; what: string; via: string }> };
        for (const u of gr.users) if (!u.allowed) problems.push(`${theme} gate:granted: accent used by ${u.what} (${u.via})`);
        await g.close();
        expect(used, 'the accent is used somewhere, so this check is not vacuous').toBeGreaterThan(2);
        expect(worst).toBeLessThanOrEqual(0.15);
        expect(problems).toEqual([]);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// V-VIS-01 visual regression
// ---------------------------------------------------------------------------------------------------------------------------------------

const SNAP_DIR = resolve(import.meta.dirname, '../__snapshots__');
const TOLERANCE = 0.001; // 0.1% of pixels
const CHANNEL_JITTER = 3; // a channel may differ by this much (sub-pixel anti-aliasing) before a pixel counts as different

/** Compares two PNGs in a blank page's canvas, so no image library is needed. Returns the share of different pixels. */
async function diffShare(helper: Page, a: Buffer, b: Buffer): Promise<{ share: number; sizeMismatch: boolean }> {
  return helper.evaluate(
    async ([x, y, jitter]) => {
      const load = (b64: string) => new Promise<ImageData>((res, rej) => {
        const img = new Image();
        img.onload = () => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d')!; g.drawImage(img, 0, 0); res(g.getImageData(0, 0, img.width, img.height)); };
        img.onerror = () => rej(new Error('decode'));
        img.src = `data:image/png;base64,${b64}`;
      });
      const [p, q] = await Promise.all([load(x as string), load(y as string)]);
      if (p.width !== q.width || p.height !== q.height) return { share: 1, sizeMismatch: true };
      let diff = 0;
      for (let i = 0; i < p.data.length; i += 4) {
        if (Math.abs(p.data[i]! - q.data[i]!) > (jitter as number) || Math.abs(p.data[i + 1]! - q.data[i + 1]!) > (jitter as number) || Math.abs(p.data[i + 2]! - q.data[i + 2]!) > (jitter as number)) diff++;
      }
      return { share: diff / (p.width * p.height), sizeMismatch: false };
    },
    [a.toString('base64'), b.toString('base64'), CHANNEL_JITTER] as const,
  );
}

/** Freezes everything that changes by itself between two captures, without touching layout. */
async function settle(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addStyleTag({ content: '[data-testid=cooling-ring]{visibility:hidden!important}*{caret-color:transparent!important}' }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
}

const fingerprint = (version: string): string => `${process.platform}-chrome-${version.split('.')[0]}`;

/** Surfaces that open the gate bump today's attempt counter, so the seeded history is written again before every capture. */
async function shoot(ext: Ext, s: Surface): Promise<Buffer> {
  await seedStats(ext, 90);
  const page = await s.open();
  await settle(page);
  const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  await page.close();
  return png;
}

describe('V-VIS-01 visual regression', () => {
  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`${theme}: every surface state matches its snapshot within 0.1% (or, on a different renderer, is at least stable and non-blank)`, async () => {
      await withEnv(async ({ ext, sites }) => {
        await prepare(ext, theme);
        const version = ext.context.browser()?.version() ?? 'unknown';
        const fp = fingerprint(version);
        const metaPath = join(SNAP_DIR, 'meta.json');
        const meta = existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as { fingerprint: string }) : null;
        const update = process.env.UPDATE_SNAPSHOTS === '1';
        const comparable = meta?.fingerprint === fp;
        const helper = await ext.context.newPage();
        await helper.goto(`${ext.base}/options.html`);
        const problems: string[] = [];
        let compared = 0;
        let stable = 0;
        mkdirSync(join(SNAP_DIR, theme), { recursive: true });
        for (const s of surfaces(ext, sites, theme)) {
          const file = join(SNAP_DIR, theme, `${s.id.replace(/[:/]/g, '_')}.png`);
          const one = await shoot(ext, s);
          if (update) {
            writeFileSync(file, one);
            continue;
          }
          // Self-consistency always runs: two captures of the same state must agree, or the baseline would be noise.
          const two = await shoot(ext, s);
          const self = await diffShare(helper, one, two);
          if (self.share > TOLERANCE) problems.push(`${theme} ${s.id}: unstable, ${(self.share * 100).toFixed(2)}% of pixels differ between two captures`);
          else stable++;
          if (one.length < 2000) problems.push(`${theme} ${s.id}: capture is blank (${one.length} bytes)`);
          if (comparable && existsSync(file)) {
            const d = await diffShare(helper, readFileSync(file), one);
            compared++;
            if (d.sizeMismatch) problems.push(`${theme} ${s.id}: size differs from the snapshot`);
            else if (d.share > TOLERANCE) problems.push(`${theme} ${s.id}: ${(d.share * 100).toFixed(2)}% of pixels differ from the snapshot`);
          } else if (comparable) problems.push(`${theme} ${s.id}: no snapshot (run UPDATE_SNAPSHOTS=1)`);
        }
        await helper.close();
        if (update) {
          writeFileSync(metaPath, JSON.stringify({ fingerprint: fp, chrome: version, note: 'Baselines are renderer-specific. A different platform or Chrome major version compares stability only; regenerate with UPDATE_SNAPSHOTS=1 pnpm test:e2e.' }, null, 2));
          return;
        }
        const total = surfaces(ext, sites, theme).length;
        expect(stable, 'every surface was captured twice').toBe(total);
        if (comparable) expect(compared, 'every surface was compared with its snapshot').toBe(total);
        expect(problems).toEqual([]);
      });
    }, 240_000);
  }
});

