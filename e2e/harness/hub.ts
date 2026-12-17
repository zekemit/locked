import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { BrowserContext, Page, Route } from 'playwright-core';

export const HUB_ORIGIN = 'https://locked.innocloud.net';
/** `wrangler dev` serves the built hub here for the whole run (started by global-setup). */
export const HUB_LOCAL = 'http://127.0.0.1:8792';
export const WEB_DIR = resolve(import.meta.dirname, '../../apps/web');
export const DIST = resolve(WEB_DIR, 'dist');

/** The extension id Chrome derives from the dev public key in wxt.config.ts (D13): first 16 bytes of SHA-256, hex mapped to a-p. */
export function devExtensionId(key: string): string {
  const h = createHash('sha256').update(Buffer.from(key, 'base64')).digest().subarray(0, 16);
  return [...h].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join('');
}

export function buildHub(extensionId: string): void {
  // vitest sets NODE_ENV=test; the hub under test must be the production build or React's development bundle ships (3x the size).
  execSync('npx vite build', {
    cwd: WEB_DIR,
    stdio: 'pipe',
    env: { ...process.env, NODE_ENV: 'production', CI: '1', VITE_EXTENSION_ID: extensionId },
  });
}

export async function startHubServer(): Promise<() => Promise<void>> {
  const child: ChildProcess = spawn('npx', ['wrangler', 'dev', '--local', '--port', '8792', '--ip', '127.0.0.1'], {
    cwd: WEB_DIR,
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'warn' },
    stdio: 'ignore',
    detached: true,
  });
  const end = Date.now() + 90_000;
  for (;;) {
    try {
      const r = await fetch(`${HUB_LOCAL}/`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > end) throw new Error('wrangler dev did not start');
    await new Promise((r) => setTimeout(r, 300));
  }
  return async () => {
    // Only the process group this function started.
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  };
}

/** Test-only pages on the hub origin (no app, no CSP), used to talk to the extension without the hub's own pings counting. */
const TEST_PAGES: Record<string, string> = {
  '/__test/blank.html': '<!doctype html><title>blank</title><p>blank</p>',
  '/__test/parent.html': '<!doctype html><title>parent</title><iframe id="f" src="/__test/frame.html"></iframe>',
  '/__test/frame.html': '<!doctype html><title>frame</title><p>frame</p>',
};

/**
 * Makes `https://locked.innocloud.net/*` in this browser context answer from the local wrangler server, headers included,
 * so the page runs on the real hub origin (which is what `externally_connectable` matches) with the real `_headers`.
 */
export async function mountHub(context: BrowserContext): Promise<void> {
  await context.route(`${HUB_ORIGIN}/**`, async (route: Route) => {
    const u = new URL(route.request().url());
    const page = TEST_PAGES[u.pathname];
    if (page) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page });
    const response = await route.fetch({ url: `${HUB_LOCAL}${u.pathname}${u.search}`, maxRedirects: 0 });
    await route.fulfill({ response });
  });
}

/** Records every request a page makes, and every CSP violation and console error. */
export interface Watch {
  requests: string[];
  violations: string[];
  errors: string[];
}
export async function watch(page: Page): Promise<Watch> {
  const w: Watch = { requests: [], violations: [], errors: [] };
  page.on('request', (r) => w.requests.push(r.url()));
  page.on('console', (m) => m.type() === 'error' && w.errors.push(m.text()));
  page.on('pageerror', (e) => w.errors.push(String(e)));
  await page.addInitScript(() => {
    (globalThis as any).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (globalThis as any).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  w.violations = [];
  return w;
}
export const violationsOf = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as any).__csp ?? []);

import { chromium, type Browser } from 'playwright-core';
import { chromePath } from './chrome.ts';

/** A Chrome with no extension installed (the "not installed" and "unsupported browser" hub states). */
export async function launchPlain(userAgent?: string): Promise<{ browser: Browser; context: BrowserContext; close(): Promise<void> }> {
  const browser = await chromium.launch({ executablePath: chromePath(), headless: false, chromiumSandbox: false, args: ['--headless=new', '--no-first-run', '--disable-dev-shm-usage', '--no-proxy-server'] });
  const context = await browser.newContext(userAgent ? { userAgent } : {});
  return { browser, context, close: () => browser.close() };
}
