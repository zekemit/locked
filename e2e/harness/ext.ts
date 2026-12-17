import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromePath } from './chrome.ts';

/** `wxt build --mode test` output (test hooks included) and `wxt build` output (production, no hooks). */
export const EXT_TEST = resolve(import.meta.dirname, '../../apps/extension/.output/chrome-mv3-test');
/** The same extension at 1.1.0 with a newer stored-data schema (built by global-setup with LOCKED_V11=1). */
export const EXT_V11 = resolve(import.meta.dirname, '../../apps/extension/.output/chrome-mv3-test-v11');
export const EXT_PROD = resolve(import.meta.dirname, '../../apps/extension/.output/chrome-mv3');
/** Test build with `use_dynamic_url: true` on the web accessible resource (S-03 candidate). */

export interface Ext {
  readonly context: BrowserContext;
  readonly extId: string;
  readonly base: string;
  readonly userDataDir: string;
  sw(): Promise<Worker>;
  /** Stops the service worker through CDP, like Chrome does after 30 s idle. The next event wakes it. */
  stopWorker(): Promise<void>;
  /** Runs `fn` in the service worker. `fn` may use `chrome.*` and `globalThis.__lockedTest`. */
  evalSw<T, A = undefined>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
  /** Sends a command from an extension page, exactly like the UI does. */
  command<T = any>(cmd: Record<string, unknown>): Promise<{ ok: boolean; data?: T; error?: any }>;
  /** Turns on "Allow in Incognito" through chrome://extensions, then re-enables the reloaded extension. */
  allowIncognito(): Promise<void>;
  /** chrome.runtime.reload() from the worker. Chrome 158 leaves a command-line-loaded extension DISABLED (unsupportedDeveloperExtension), so this re-enables it. */
  reload(): Promise<void>;
  close(): Promise<void>;
}

export interface LaunchOptions {
  extDir?: string;
  userDataDir?: string;
  /** Time zone for the whole browser (TZ), e.g. `Pacific/Kiritimati`. */
  tz?: string;
  /** Origins treated as secure so a page service worker can register on http://*.test. */
  secureOrigins?: string[];
  /** Keep Chrome's back/forward cache (Playwright disables it by default). */
  bfcache?: boolean;
  /** Opens `--remote-debugging-port` so a raw CDP client can reach pages Playwright does not track (incognito). */
  debugPort?: number;
}

export async function launchExt(opts: LaunchOptions = {}): Promise<Ext> {
  const extDir = opts.extDir ?? EXT_TEST;
  const userDataDir = opts.userDataDir ?? mkdtempSync(join(tmpdir(), 'locked-s3-'));
  const args = [
    '--headless=new',
    `--disable-extensions-except=${extDir}`,
    `--load-extension=${extDir}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--host-resolver-rules=MAP *.test 127.0.0.1',
    '--no-proxy-server',
    '--no-first-run',
    '--disable-dev-shm-usage',
    ...(opts.debugPort ? [`--remote-debugging-port=${opts.debugPort}`] : []),
    '--no-default-browser-check',
    ...(opts.secureOrigins?.length ? [`--unsafely-treat-insecure-origin-as-secure=${opts.secureOrigins.join(',')}`] : []),
  ];
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath(),
    headless: false,
    chromiumSandbox: false,
    args,
    ...(opts.bfcache ? { ignoreDefaultArgs: ['--disable-back-forward-cache'] } : {}),
    ...(opts.tz ? { env: { ...process.env, TZ: opts.tz } as Record<string, string> } : {}),
  });
  await context.addInitScript('globalThis.__name = (f) => f;');
  let helper: Page | null = null;
  let base = '';
  /** Playwright keeps listing a stopped worker and re-attaches the same object when it restarts, so `cold` tracks what we did. */
  let cold = false;
  const live = (): Worker | undefined => context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
  /** A stopped worker only restarts for an event: send the harmless read command from an extension page. */
  const wake = async (): Promise<void> => {
    if (!base) return;
    const page = await helperPage();
    void page.evaluate(() => chrome.runtime.sendMessage({ t: 'state.snapshot', v: 1 })).catch(() => undefined);
  };
  /** A page on the extension origin: its CDP session reaches the extension's service worker partition, and it can send commands. */
  const helperPage = async (): Promise<Page> => {
    const page = helper ?? (helper = await context.newPage());
    if (!page.url().startsWith(base)) await page.goto(`${base}/options.html`);
    return page;
  };
  const findSw = async (): Promise<Worker> => {
    if (cold) {
      await wake().catch(() => undefined);
      const end = Date.now() + 15000;
      for (;;) {
        const w = live();
        if (w) {
          const ok = await Promise.race([w.evaluate('1').then(() => true, () => false), sleep(1500).then(() => false)]);
          if (ok) {
            cold = false;
            return w;
          }
        }
        if (Date.now() > end) throw new Error('The service worker did not restart');
        await wake().catch(() => undefined);
        await sleep(200);
      }
    }
    const existing = live();
    if (existing) return existing;
    const wait = context.waitForEvent('serviceworker', { timeout: 15000, predicate: (w) => w.url().startsWith('chrome-extension://') });
    wait.catch(() => undefined);
    await wake().catch(() => undefined);
    return wait;
  };
  const first = live() ?? (await context.waitForEvent('serviceworker', { timeout: 15000, predicate: (w) => w.url().startsWith('chrome-extension://') }));
  const extId = new URL(first.url()).host;
  base = `chrome-extension://${extId}`;

  const self: Ext = {
    context,
    extId,
    base,
    userDataDir,
    async sw() {
      const w = await findSw();
      await w.evaluate('globalThis.__name = (f) => f;').catch(() => undefined);
      return w;
    },
    async stopWorker() {
      const page = await helperPage();
      await sleep(300); // let any event the page load caused finish, so nothing re-wakes the worker right after the stop
      const cdp = await context.newCDPSession(page);
      // Playwright's serviceWorkers() list stays stale after a stop, so watch the protocol's own status events.
      let stopped = false;
      cdp.on('ServiceWorker.workerVersionUpdated', (e: { versions: Array<{ scriptURL: string; runningStatus: string }> }) => {
        for (const v of e.versions) if (v.scriptURL.includes(extId) && v.runningStatus === 'stopped') stopped = true;
      });
      await cdp.send('ServiceWorker.enable');
      // enable() replays the current state: ignore a "stopped" that was already true before we asked.
      await sleep(150);
      stopped = false;
      await cdp.send('ServiceWorker.stopAllWorkers');
      for (let i = 0; i < 50 && !stopped; i++) await sleep(100);
      await cdp.detach();
      if (!stopped) throw new Error('The service worker did not stop');
      cold = true;
    },
    async evalSw(fn, arg) {
      const w = await self.sw();
      return w.evaluate(fn as never, arg as never) as never;
    },
    async command(cmd) {
      const page = await helperPage();
      return page.evaluate((c) => chrome.runtime.sendMessage(c), cmd);
    },
    async allowIncognito() {
      const page = await context.newPage();
      await page.goto('chrome://extensions');
      await page.evaluate(async (id) => {
        const c = chrome as any;
        await c.developerPrivate.updateExtensionConfiguration({ extensionId: id, incognitoAccess: true });
      }, extId);
      await sleep(1200);
      await page.evaluate(async (id) => (chrome as any).management.setEnabled(id, true), extId);
      await page.close();
      await self.sw();
    },
    async reload() {
      await self.evalSw(async () => { setTimeout(() => chrome.runtime.reload(), 50); });
      await sleep(2000);
      const page = await context.newPage();
      await page.goto('chrome://extensions');
      await page.evaluate(async (id) => (chrome as any).management.setEnabled(id, true), extId);
      await page.close();
      cold = true;
      await self.sw();
    },
    close: () => context.close(),
  };
  return self;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls until `fn` returns a truthy value, or fails with the last value. */
export async function until<T>(fn: () => Promise<T> | T, { timeout = 8000, every = 100, label = 'condition' } = {}): Promise<NonNullable<T>> {
  const end = Date.now() + timeout;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last as NonNullable<T>;
    await sleep(every);
  }
  throw new Error(`Timed out waiting for ${label}; last value: ${JSON.stringify(last)}`);
}

/** Evaluates `expression` in the first page target whose URL starts with `urlPrefix`, over a raw browser-level CDP connection. */
export async function evalInTarget(port: number, urlPrefix: string, expression: string): Promise<unknown> {
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error('CDP connect failed')); });
  let n = 0;
  const pending = new Map<number, (m: any) => void>();
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id && pending.has(m.id)) pending.get(m.id)!(m); };
  const call = (method: string, params: object = {}, sessionId?: string): Promise<any> =>
    new Promise((res, rej) => {
      const id = ++n;
      pending.set(id, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  try {
    const { targetInfos } = await call('Target.getTargets');
    const t = (targetInfos as Array<{ type: string; url: string; targetId: string }>).find((x) => x.type === 'page' && x.url.startsWith(urlPrefix));
    if (!t) throw new Error(`no page target for ${urlPrefix}`);
    const { sessionId } = await call('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    return r.result.value;
  } finally {
    ws.close();
  }
}
