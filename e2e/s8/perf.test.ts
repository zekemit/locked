import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { chromePath } from '../harness/chrome.ts';
import { HUB_LOCAL } from '../harness/hub.ts';
import { withEnv } from '../s3/kit.ts';
import { prepare } from './surfaces.ts';

const PROD = resolve(import.meta.dirname, '../../apps/extension/.output/chrome-mv3');
const RESULTS = resolve(import.meta.dirname, '../results');

/** Every JS file the popup loads before it can paint: its entry, its module preloads and their static imports. Dynamic imports are lazy and not counted. */
export function popupScripts(dir: string): string[] {
  const html = readFileSync(join(dir, 'popup.html'), 'utf8');
  const roots = [...html.matchAll(/(?:src|href)="\/(chunks\/[^"]+\.js)"/g)].map((m) => m[1]!);
  const seen = new Set<string>();
  const walk = (f: string): void => {
    if (seen.has(f)) return;
    seen.add(f);
    const src = readFileSync(join(dir, f), 'utf8');
    for (const m of src.matchAll(/(?:^|[;}\s])(?:import|export)\s*(?:[^'"();]*?\sfrom\s*)?["']\.\/([^"']+\.js)["']/g)) walk(`chunks/${m[1]!}`);
  };
  roots.forEach(walk);
  return [...seen];
}

const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)]!;
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

describe('V-PERF-01 popup budget', () => {
  it('the production popup ships at most 120 KB of gzipped JavaScript before first paint', () => {
    const files = popupScripts(PROD);
    expect(files.length).toBeGreaterThanOrEqual(3);
    const rows = files.map((f) => ({ file: f, raw: readFileSync(join(PROD, f)).length, gzip: gzipSync(readFileSync(join(PROD, f)), { level: 9 }).length }));
    const gz = rows.reduce((n, r) => n + r.gzip, 0);
    mkdirSync(RESULTS, { recursive: true });
    writeFileSync(join(RESULTS, 's8-popup-bundle.json'), JSON.stringify({ gzipBytes: gz, gzipKB: +(gz / 1024).toFixed(1), files: rows }, null, 2));
    expect(gz / 1024, `popup JS gzip ${(gz / 1024).toFixed(1)} KB`).toBeLessThanOrEqual(120);
  });

  it('opens interactive in under 150 ms at p95 (the 40 ms aspiration is reported, not gated)', async () => {
    await withEnv(async ({ ext, sites }) => {
      await prepare(ext, 'light');
      const times: number[] = [];
      const page = await ext.context.newPage();
      await page.setViewportSize({ width: 360, height: 276 });
      await page.addInitScript(() => {
        const w = window as unknown as { __tti?: number };
        const mo = new MutationObserver(() => {
          const el = document.querySelector('[data-testid=popup]:not([data-state=loading])');
          if (el && w.__tti === undefined) {
            // interactive = the ready state is in the DOM and the next frame has been produced
            requestAnimationFrame(() => requestAnimationFrame(() => void (w.__tti = performance.now())));
            mo.disconnect();
          }
        });
        mo.observe(document, { childList: true, subtree: true, attributes: true });
      });
      const url = `${ext.base}/popup.html#tab=${encodeURIComponent(sites.url('example.test', '/'))}`;
      for (let i = 0; i < 25; i++) {
        await page.goto('about:blank');
        await page.goto(url);
        await page.waitForFunction(() => (window as unknown as { __tti?: number }).__tti !== undefined, undefined, { timeout: 5000 });
        const t = await page.evaluate(() => (window as unknown as { __tti: number }).__tti);
        if (i >= 5) times.push(t); // the first loads warm Chrome's code cache, as it is for a real user
      }
      mkdirSync(RESULTS, { recursive: true });
      writeFileSync(join(RESULTS, 's8-popup-tti.json'), JSON.stringify({ samples: times.length, medianMs: +median(times).toFixed(1), p95Ms: +p95(times).toFixed(1), maxMs: +Math.max(...times).toFixed(1), note: 'test-mode build, headless Chrome, warm service worker, 25 loads with the first 5 discarded' }, null, 2));
      expect(p95(times), `TTI median ${median(times).toFixed(1)} ms, p95 ${p95(times).toFixed(1)} ms`).toBeLessThan(150);
    });
  });
});

describe('V-PERF-01 hub budget (Lighthouse, mobile preset: 4x CPU slowdown, slow 4G simulated)', () => {
  it('scores at least 95 and paints the largest element in under 2.0 s on every route', async () => {
    const port = 9347;
    const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: [`--remote-debugging-port=${port}`, '--no-sandbox', '--headless=new'] });
    try {
      const { default: lighthouse } = (await import('lighthouse')) as unknown as { default: (url: string, flags: Record<string, unknown>) => Promise<{ lhr: { categories: { performance: { score: number } }; audits: Record<string, { numericValue?: number; displayValue?: string }> } } | undefined> };
      const out: Record<string, { score: number; lcpMs: number; tbtMs: number; cls: number }> = {};
      for (const path of ['/', '/presets', '/insights', '/privacy']) {
        const go = () => lighthouse(`${HUB_LOCAL}${path}`, { port, logLevel: 'error', output: 'json', onlyCategories: ['performance'], formFactor: 'mobile', screenEmulation: { mobile: true, width: 375, height: 812, deviceScaleFactor: 2, disabled: false } });
        let run = await go();
        // Chrome's first navigation after launch is sometimes answered with an interstitial; that is a harness hiccup, not a score.
        if (run!.lhr.categories.performance.score === null || run!.lhr.categories.performance.score === undefined) run = await go();
        const lhr = run!.lhr;
        out[path] = {
          score: Math.round(lhr.categories.performance.score * 100),
          lcpMs: Math.round(lhr.audits['largest-contentful-paint']!.numericValue!),
          tbtMs: Math.round(lhr.audits['total-blocking-time']!.numericValue!),
          cls: +(lhr.audits['cumulative-layout-shift']!.numericValue ?? 0).toFixed(3),
        };
      }
      mkdirSync(RESULTS, { recursive: true });
      writeFileSync(join(RESULTS, 's8-hub-lighthouse.json'), JSON.stringify({ preset: 'mobile, simulated throttling (4x CPU, 1.6 Mbps, 150 ms RTT)', server: 'wrangler dev --local (Workers Static Assets)', routes: out }, null, 2));
      for (const [path, r] of Object.entries(out)) {
        expect(r.score, `${path} ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(95);
        expect(r.lcpMs, `${path} LCP`).toBeLessThan(2000);
      }
    } finally {
      await browser.close();
    }
  }, 300_000);
});

