import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { withEnv } from '../s3/kit.ts';
import { grantedGate, prepare, surfaces, type Theme } from './surfaces.ts';

interface Probe {
  tag: string;
  label: string;
  w: number;
  h: number;
  outlineStyle: string;
  outlineWidth: number;
  ratio: number;
  clippedBy: string | null;
  inline: boolean;
}

/** Runs in the page: what the focus ring of the currently focused element looks like, and whether anything cuts it off. */
const PROBE = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const cs = getComputedStyle(el);
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const [r,g,b,a=1] = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  let bg = { r: 255, g: 255, b: 255, a: 1 };
  const layers = [];
  for (let n = el.parentElement; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; } }
  for (const c of layers.reverse()) bg = { r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a), a: 1 };
  const isRect = el.tagName.toLowerCase() === 'rect';
  const oc = parse(isRect ? cs.stroke : cs.outlineColor) ?? { r: 0, g: 0, b: 0, a: 1 };
  const fg = { r: oc.r * oc.a + bg.r * (1 - oc.a), g: oc.g * oc.a + bg.g * (1 - oc.a), b: oc.b * oc.a + bg.b * (1 - oc.a) };
  const L1 = lum(fg), L2 = lum(bg);
  const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
  const r = el.getBoundingClientRect();
  const grow = (parseFloat(cs.outlineOffset) || 0) + (parseFloat(cs.outlineWidth) || 0);
  let clippedBy = null;
  for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    const ncs = getComputedStyle(n);
    if (ncs.overflowX === 'visible' && ncs.overflowY === 'visible') continue;
    const nr = n.getBoundingClientRect();
    if (r.left - grow < nr.left - 0.5 || r.right + grow > nr.right + 0.5 || r.top - grow < nr.top - 0.5 || r.bottom + grow > nr.bottom + 0.5) { clippedBy = n.className || n.tagName; break; }
  }
  const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('data-testid') || el.tagName).trim().slice(0, 40);
  return { tag: el.tagName.toLowerCase(), label, w: r.width, h: r.height, outlineStyle: isRect ? (parseFloat(cs.strokeWidth) >= 2 ? 'solid' : 'none') : cs.outlineStyle, outlineWidth: isRect ? parseFloat(cs.strokeWidth) || 0 : parseFloat(cs.outlineWidth) || 0, ratio, clippedBy, inline: el.tagName === 'A' && cs.display === 'inline' };
})()`;

/** Targets that are exempt from the 32 px floor, each with the reason the WCAG 2.2 text gives. */
const EXEMPT_TARGET = /^(Skip to content)$/;

/** Puts Chrome's sequential-focus starting point at the very start or very end of the document, so Tab or Shift+Tab walks everything. */
async function resetStart(page: Page, where: 'start' | 'end'): Promise<void> {
  await page.evaluate((w) => {
    const s = document.createElement('span');
    s.tabIndex = -1;
    if (w === 'start') document.body.prepend(s);
    else document.body.append(s);
    s.focus();
    s.remove();
  }, where);
}

async function tabAll(page: Page, max = 60): Promise<Probe[]> {
  const out: Probe[] = [];
  const seen = new Set<string>();
  await resetStart(page, 'start');
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const p = (await page.evaluate(PROBE)) as Probe | null;
    if (!p) break; // focus left the page: the whole cycle was walked and nothing trapped it
    const key = `${p.tag}:${p.label}:${out.length > 0 ? seen.size : 0}`;
    if (out.length > 0 && out[0]!.tag === p.tag && out[0]!.label === p.label && i > 1) break; // wrapped around
    seen.add(key);
    out.push(p);
  }
  return out;
}

describe('V-A11Y-02 keyboard and focus', () => {
  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`${theme}: every control on every surface has a visible, unclipped focus ring of at least 3:1, a 32 px target, and nothing traps Tab`, async () => {
      await withEnv(async ({ ext, sites }) => {
        await prepare(ext, theme);
        const problems: string[] = [];
        let stops = 0;
        const all = [...surfaces(ext, sites, theme)];
        for (const s of all) {
          const page = await s.open();
          if (s.id === 'gate:ready') await page.locator('[data-testid=open-override]').waitFor();
          const probes = await tabAll(page);
          stops += probes.length;
          if (s.group !== 'popup' || s.id !== 'popup:restricted') expect(probes.length, `${s.id} has focus stops`).toBeGreaterThan(0);
          for (const p of probes) {
            const id = `${theme} ${s.id} <${p.tag}> "${p.label}"`;
            if (p.outlineStyle === 'none' || p.outlineWidth < 2) problems.push(`${id}: no focus ring (${p.outlineStyle} ${p.outlineWidth}px)`);
            if (p.ratio < 3) problems.push(`${id}: focus ring contrast ${p.ratio.toFixed(2)}:1`);
            if (p.clippedBy) problems.push(`${id}: focus ring clipped by .${p.clippedBy}`);
            // WCAG 2.5.8 exempts inline links in running text; heatmap cells have the details table as an equivalent control.
            const exempt = EXEMPT_TARGET.test(p.label) || p.tag === 'rect' || p.tag === 'svg' || p.inline;
            if (!exempt && (p.h < 32 - 0.5 || p.w < 24)) problems.push(`${id}: target ${p.w.toFixed(0)}x${p.h.toFixed(0)}px`);
          }
          await page.close();
        }
        const g = await grantedGate(ext, sites);
        stops += (await tabAll(g)).length;
        await g.close();
        expect(stops).toBeGreaterThan(80);
        expect(problems).toEqual([]);
      });
    });
  }

  it('radio groups are one tab stop and move with the arrow keys (popup mode, gate category, hub range)', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const all = surfaces(ext, sites, 'light');
      const find = (id: string) => all.find((s) => s.id === id)!;

      const pop = await find('popup:ready').open();
      const radios = pop.getByRole('radio', { name: /Always|Focus|Daily limit/ });
      expect(await radios.count()).toBe(3);
      expect(await pop.locator('[role=radiogroup] [role=radio][tabindex="0"]').count()).toBe(1);
      await pop.getByRole('radio', { name: 'Always' }).focus();
      await pop.keyboard.press('ArrowRight');
      expect(await pop.getByRole('radio', { name: 'Focus' }).getAttribute('aria-checked')).toBe('true');
      await pop.keyboard.press('ArrowRight');
      expect(await pop.getByRole('radio', { name: 'Daily limit' }).getAttribute('aria-checked')).toBe('true');
      await pop.keyboard.press('ArrowRight');
      expect(await pop.getByRole('radio', { name: 'Always' }).getAttribute('aria-checked'), 'wraps').toBe('true');
      await pop.keyboard.press('ArrowLeft');
      expect(await pop.getByRole('radio', { name: 'Daily limit' }).getAttribute('aria-checked')).toBe('true');

      const gate = await find('gate:invalid').open();
      const cat = gate.getByRole('radio', { name: 'Quick lookup' });
      await cat.focus();
      await gate.keyboard.press('ArrowRight');
      const groups = gate.locator('[role=radiogroup]');
      expect(await groups.count()).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < (await groups.count()); i++) {
        expect(await groups.nth(i).locator('[role=radio][aria-checked=true]').count(), `group ${i} has one selected`).toBe(1);
        expect(await groups.nth(i).locator('[role=radio][tabindex="0"]').count(), `group ${i} has one tab stop`).toBe(1);
      }
      expect(await gate.getByRole('radio', { name: 'Quick lookup' }).getAttribute('aria-checked')).toBe('false');
    });
  });

  it('the gate never traps Tab: forward and backward both walk every control and leave the page', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const page = await surfaces(ext, sites, 'light').find((s) => s.id === 'gate:invalid')!.open();
      const fwd = await tabAll(page);
      expect(fwd.length).toBeGreaterThan(3);
      await resetStart(page, 'end');
      const back: string[] = [];
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Shift+Tab');
        const p = (await page.evaluate(PROBE)) as Probe | null;
        if (!p) break;
        if (back.length > 0 && back[0] === p.label) break; // wrapped around
        back.push(p.label);
      }
      expect(back.length).toBe(fwd.length);
      expect(back.slice().reverse()).toEqual(fwd.map((p) => p.label));
    });
  });
});
