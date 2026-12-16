import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');
const walk = (dir: string, exts: readonly string[]): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && exts.some((x) => e.name.endsWith(x)) && !e.parentPath.includes('node_modules')).map((e) => join(e.parentPath, e.name)) : [];
const read = (f: string): string => readFileSync(f, 'utf8');
const rel = (f: string): string => relative(ROOT, f);

const SRC = ['packages/ui/src', 'apps/extension/src', 'apps/web/src'].map((d) => join(ROOT, d));
const TSX = SRC.flatMap((d) => walk(d, ['.ts', '.tsx']));

describe('no inline style anywhere in the UI (extension CSP style-src self; hub CSP without unsafe-inline)', () => {
  it('finds source files to scan', () => {
    expect(TSX.length).toBeGreaterThan(20);
  });
  it.each([
    ['a React style prop', /\bstyle\s*=\s*\{/],
    ['a style attribute string', /\bstyle\s*=\s*["']/],
    ['assigning element.style', /\.style\.[a-zA-Z]+\s*=[^=]/],
    ['style.setProperty / cssText', /\.style\.(setProperty|cssText)|\bcssText\b/],
    ['setAttribute("style")', /setAttribute\(\s*['"]style['"]/],
    ['an injected <style> tag', /createElement\(\s*['"]style['"]/],
  ])('has no %s', (_name, re) => {
    const hits = TSX.filter((f) => re.test(read(f))).map(rel);
    expect(hits).toEqual([]);
  });
});

describe('UI surfaces never write storage (single writer: the service worker)', () => {
  const surfaces = [...walk(join(ROOT, 'apps/extension/src/ui'), ['.ts', '.tsx']), ...walk(join(ROOT, 'apps/extension/src/entrypoints'), ['.ts', '.tsx']).filter((f) => !/background\.ts$/.test(f)), ...walk(join(ROOT, 'packages/ui/src'), ['.ts', '.tsx'])];
  it('scans the popup, gate, dashboard and shared components', () => {
    expect(surfaces.length).toBeGreaterThan(15);
  });
  it('makes no chrome.storage set/remove/clear call and builds no storage adapter', () => {
    const bad = surfaces.filter((f) => /storage\s*\.\s*(local|sync|session|managed)\s*\.\s*(set|remove|clear|setAccessLevel)\b/.test(read(f)) || /createStorageAdapter|ports\.storage|\.storage\.set\(|setBadge/.test(read(f))).map(rel);
    expect(bad).toEqual([]);
  });
  it('talks to the worker only through the command bus', () => {
    const bad = surfaces.filter((f) => /runtime\s*\.\s*sendMessage/.test(read(f)) && !/adapters\/bus/.test(f)).map(rel);
    expect(bad).toEqual([]);
  });
});

describe('packages/ui stays local, presentational and library-free', () => {
  const ui = walk(join(ROOT, 'packages/ui/src'), ['.ts', '.tsx']);
  it('has no network, storage or timer-driven fetch APIs', () => {
    const bad = ui.filter((f) => /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b|chrome\.|localStorage|indexedDB/.test(read(f))).map(rel);
    expect(bad).toEqual([]);
  });
  it('depends on no chart or animation library', () => {
    const pkgs = ['packages/ui/package.json', 'apps/extension/package.json'].map((p) => JSON.parse(read(join(ROOT, p))) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> });
    const names = pkgs.flatMap((p) => Object.keys({ ...p.dependencies, ...p.devDependencies }));
    expect(names.filter((n) => /^(d3|d3-.*|chart\.js|recharts|highcharts.*|echarts.*|plotly.*|apexcharts|victory.*|@nivo\/.*|@visx\/.*|framer-motion|motion|gsap|lottie.*)$/.test(n))).toEqual([]);
  });
  it('animates nothing but transform and opacity', () => {
    const css = read(join(ROOT, 'packages/ui/src/styles/base.css'));
    for (const m of css.matchAll(/transition:\s*([^;]+);/g)) expect(m[1]).toMatch(/^(none|(transform|opacity)\b)/);
  });
});

describe('gate behaviour guards (I-NAV-07)', () => {
  const gate = read(join(ROOT, 'apps/extension/src/ui/gate/Gate.tsx'));
  it('Return to Focus navigates forward and never calls history.back()', () => {
    expect(gate).not.toMatch(/history\.(back|go)\(/);
    expect(gate).toMatch(/chrome\.tabs\.update/);
    expect(gate).toMatch(/chrome:\/\/newtab/);
  });
  it('a granted override replaces the gate entry so Back skips it', () => {
    expect(gate).toMatch(/location\.replace\(r\.data\.navigateTo\)/);
  });
});
