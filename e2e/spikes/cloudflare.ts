import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { chromePath, sleep } from '../harness/chrome.ts';
import type { SpikeResult } from './types.ts';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));

export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests";
const HEADERS_FILE = `/*
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()
  Cross-Origin-Opener-Policy: same-origin
  Content-Security-Policy: ${CSP}
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;

async function buildSpikeApp(): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), 'locked-webcsp-'));
  await build({ root: join(here, 'web-csp'), logLevel: 'error', plugins: [react(), tailwind()], build: { outDir, emptyOutDir: true } });
  return outDir;
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

async function serveStatic(dist: string): Promise<{ origin: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    let file = join(dist, p === '/' ? 'index.html' : p);
    if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
    res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream');
    res.setHeader('content-security-policy', CSP);
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { origin: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

async function spikeCsp(): Promise<SpikeResult> {
  const dist = await buildSpikeApp();
  const srv = await serveStatic(dist);
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true, chromiumSandbox: false, args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage();
    const consoleErrors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    await page.addInitScript('globalThis.__name = (f) => f;');
    await page.addInitScript(`window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push({ directive: e.violatedDirective, blocked: e.blockedURI, sample: e.sample }));`);
    await page.goto(srv.origin + '/');
    await page.waitForSelector('#react-style');
    await sleep(500);
    const r = await page.evaluate(() => {
      const w = (id: string) => getComputedStyle(document.getElementById(id)!).width;
      return {
        violations: (window as unknown as { __csp: unknown[] }).__csp,
        tailwindPadding: getComputedStyle(document.getElementById('tailwind')!).paddingTop,
        reactStyleProp: { width: w('react-style'), background: getComputedStyle(document.getElementById('react-style')!).backgroundColor, hasStyleAttribute: document.getElementById('react-style')!.hasAttribute('style') },
        cssomWidth: w('cssom'),
        svgAttrWidth: document.getElementById('svg-attr')!.getBoundingClientRect().width,
        keyframeAnimationRunning: document.getAnimations().length,
      };
    });
    const clean = r.violations.length === 0 && r.tailwindPadding === '16px' && r.svgAttrWidth === 40;
    return {
      id: 'S-08', question: "Hub CSP style-src 'self' (no unsafe-inline) with React 19 + Tailwind v4 production build",
      status: clean ? 'PASS' : 'FAIL',
      observed: { csp: CSP, ...r, consoleErrors },
      decision: clean
        ? (r.reactStyleProp.width === '40px'
            ? "style-src 'self' works: Tailwind v4 output, CSSOM writes, SVG presentation attributes, keyframe animation and even React's client-rendered style prop apply with zero violations. The no-inline-style lint rule stays as a defensive rule (SSR/hydration or setAttribute('style') would be blocked)."
            : "style-src 'self' works for Tailwind, CSSOM writes and SVG attributes with zero violations; React's style prop is blocked or ignored (see observed.reactStyleProp), so the no-style-prop lint rule is REQUIRED.")
        : "Violations observed; see observed.violations. Keep unsafe-inline out and fix the offending pattern, or document the exception.",
    };
  } finally {
    await browser.close();
    await srv.close();
  }
}

async function wrangler(dir: string, port: number): Promise<{ proc: ChildProcess; log: () => string; stop(): Promise<void> }> {
  let buf = '';
  const proc = spawn('pnpm', ['--filter', '@locked/e2e', 'exec', 'wrangler', 'dev', '--config', join(dir, 'wrangler.jsonc'), '--port', String(port), '--ip', '127.0.0.1'], {
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1', WRANGLER_LOG: 'info' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout?.on('data', (d) => (buf += d));
  proc.stderr?.on('data', (d) => (buf += d));
  for (let i = 0; i < 120; i++) {
    if (/Ready on|Listening on/i.test(buf)) break;
    if (proc.exitCode !== null) throw new Error(`wrangler exited: ${buf.slice(-800)}`);
    await sleep(500);
  }
  if (!/Ready on|Listening on/i.test(buf)) { proc.kill('SIGKILL'); throw new Error(`wrangler did not start: ${buf.slice(-800)}`); }
  return { proc, log: () => buf, stop: async () => { proc.kill('SIGTERM'); await sleep(500); proc.kill('SIGKILL'); } };
}

async function variantDir(dist: string, ignoreHeaders: boolean): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), `locked-cf-${ignoreHeaders ? 'ignore' : 'plain'}-`));
  const assets = join(dir, 'dist');
  cpSync(dist, assets, { recursive: true });
  writeFileSync(join(assets, '_headers'), HEADERS_FILE);
  writeFileSync(join(assets, '.assetsignore'), ignoreHeaders ? '_headers\n_redirects\n*.map\n.DS_Store\n' : '*.map\n.DS_Store\n');
  writeFileSync(join(dir, 'wrangler.jsonc'), JSON.stringify({
    name: 'locked-web-spike', compatibility_date: '2026-12-16', workers_dev: false, preview_urls: false,
    assets: { directory: './dist', not_found_handling: 'single-page-application' },
  }, null, 2));
  return dir;
}

async function probe(base: string) {
  const pick = (h: Headers) => ({ hsts: h.get('strict-transport-security'), nosniff: h.get('x-content-type-options'), xfo: h.get('x-frame-options'), coop: h.get('cross-origin-opener-policy'), cspStartsWith: h.get('content-security-policy')?.slice(0, 40) ?? null, cspExact: h.get('content-security-policy') === CSP, cache: h.get('cache-control'), contentType: h.get('content-type') });
  const get = async (p: string) => { const r = await fetch(base + p); const text = await r.text(); return { status: r.status, ...pick(r.headers), bodyLooksLikeHeadersFile: text.includes('Strict-Transport-Security:') && !text.includes('<html'), bodyIsIndexHtml: text.includes('<div id="root">') }; };
  const assetPath = (await (await fetch(base + '/')).text()).match(/\/assets\/[^"']+\.js/)?.[0] ?? '/assets/none.js';
  return { '/': await get('/'), '/insights (SPA fallback)': await get('/insights'), '/deep/link/x': await get('/deep/link/x'), '/_headers': await get('/_headers'), '/assets/missing.js': await get('/assets/missing.js'), [assetPath]: await get(assetPath) };
}

async function spikeHeaders(): Promise<SpikeResult> {
  const dist = await buildSpikeApp();
  const out: Record<string, unknown> = {};
  let startError: string | null = null;
  for (const [label, ignore, port] of [['assetsignoreWithoutHeaders', false, 8791], ['assetsignoreListsHeaders', true, 8792]] as const) {
    const dir = await variantDir(dist, ignore);
    let w: Awaited<ReturnType<typeof wrangler>> | undefined;
    try {
      w = await wrangler(dir, port);
      out[label] = await probe(`http://127.0.0.1:${port}`);
    } catch (e) {
      startError = String((e as Error).message).slice(0, 900);
      out[label] = { error: startError };
    } finally {
      await w?.stop();
    }
  }
  const a = out.assetsignoreWithoutHeaders as any;
  const b = out.assetsignoreListsHeaders as any;
  const applied = (v: any, p: string) => v?.[p]?.hsts === 'max-age=31536000; includeSubDomains' && v?.[p]?.cspExact === true && v?.[p]?.xfo === 'DENY';
  const rootOk = applied(a, '/');
  const fallbackOk = applied(a, '/insights (SPA fallback)');
  const ignoreBreaks = !applied(b, '/');
  const decision = startError && !a?.['/']
    ? 'wrangler dev could not run in this sandbox; local verification impossible. PENDING_LIVE_DEPLOY: run tooling/post-deploy-check.sh https://locked.innocloud.net after the first deploy.'
    : `Local wrangler dev (workerd): _headers applied on / = ${rootOk}; on SPA-fallback route /insights = ${fallbackOk}; /_headers served as a public file = ${Boolean(a?.['/_headers']?.bodyLooksLikeHeadersFile)}; listing _headers in .assetsignore ${ignoreBreaks ? 'REMOVES the headers (do not list it)' : 'did not remove the headers locally'}. The same checks MUST be repeated against the live edge (PENDING_LIVE_DEPLOY).`;
  return {
    id: 'S-05', question: '_headers applied to SPA-fallback responses; effect of listing _headers in .assetsignore',
    status: 'PENDING_LIVE_DEPLOY',
    observed: { ...out, liveCommand: 'bash tooling/post-deploy-check.sh https://locked.innocloud.net' },
    decision,
  };
}

export async function runCloudflareSpikes(): Promise<SpikeResult[]> {
  const out: SpikeResult[] = [];
  out.push(await spikeCsp());
  out.push(await spikeHeaders());
  return out;
}
