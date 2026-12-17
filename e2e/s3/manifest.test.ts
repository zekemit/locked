import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXT_PROD, EXT_TEST } from '../harness/ext.ts';
import { withEnv } from './kit.ts';

const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8');
const jsFiles = (dir: string, rel = ''): string[] =>
  readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? jsFiles(dir, join(rel, e.name)) : e.name.endsWith('.js') ? [join(rel, e.name)] : []));

describe('I-MAN-01 manifest snapshot', () => {
  const m = manifest(EXT_PROD);
  it('permissions are exactly the five, host permission is <all_urls>', () => {
    expect([...m.permissions].sort()).toEqual(['alarms', 'declarativeNetRequestWithHostAccess', 'idle', 'storage', 'webNavigation']);
    expect(m.host_permissions).toEqual(['<all_urls>']);
    expect(m.optional_permissions).toBeUndefined();
  });
  it('incognito spanning, minimum Chrome 128, MV3 service worker module', () => {
    expect(m.manifest_version).toBe(3);
    expect(m.incognito).toBe('spanning');
    expect(m.minimum_chrome_version).toBe('128');
    expect(m.background).toEqual({ type: 'module', service_worker: 'background.js' });
  });
  it('no key in a production build; the test build pins one', () => {
    expect(m.key).toBeUndefined();
    expect(manifest(EXT_TEST).key).toMatch(/^MII/);
  });
  it('extension pages CSP forbids every network connection', () => {
    const csp: string = m.content_security_policy.extension_pages;
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline|https?:/);
  });
  it('I-EXT-03 production manifest: only the hub may talk to the extension; localhost only outside production', () => {
    expect(m.externally_connectable.matches).toEqual(['https://locked.innocloud.net/*']);
    expect(manifest(EXT_TEST).externally_connectable.matches).toContain('http://localhost:5173/*');
  });
  it('the production bundle contains no test hook, test clock or DNR poison switch', () => {
    const files = jsFiles(EXT_PROD);
    expect(files.length).toBeGreaterThan(2);
    for (const f of files) {
      const src = read(EXT_PROD, f);
      for (const needle of ['__lockedTest', 'clockOffsetMs', 'poisonDnr', 'setTimeZone', '__LOCKED_TEST__']) expect(src, `${f} contains ${needle}`).not.toContain(needle);
    }
    expect(read(EXT_TEST, 'background.js')).toContain('__lockedTest');
  });
});

describe('I-DNR-06 web accessible resources', () => {
  it('manifest lists blocked.html and nothing else', () => {
    expect(manifest(EXT_PROD).web_accessible_resources).toEqual([{ resources: ['blocked.html'], matches: ['<all_urls>'], use_dynamic_url: true }]);
  });
  it('with use_dynamic_url a web page cannot load any extension file, including blocked.html (no fingerprint)', async () => {
    await withEnv(async ({ ext, sites }) => {
      const page = await ext.context.newPage();
      await page.goto(sites.url('other.test'));
      const results = await page.evaluate(async (base) => {
        const get = (p: string) => fetch(`${base}/${p}`).then((r) => r.status, () => 'blocked');
        return { gate: await get('blocked.html'), options: await get('options.html'), popup: await get('popup.html'), bg: await get('background.js'), manifest: await get('manifest.json'), font: await get('fonts/Geist-Variable.latin.woff2') };
      }, ext.base);
      for (const k of ['gate', 'options', 'popup', 'bg', 'manifest', 'font'] as const) expect(results[k], k).toBe('blocked');
    });
  });
});

describe('I-STO-02 single writer', () => {
  it('only the service worker context writes chrome.storage', async () => {
    await withEnv(async ({ ext, sites }) => {
      // Count every storage write made from page contexts (popup, options, gate) while the worker works.
      const counters: Array<() => Promise<number>> = [];
      for (const path of ['popup.html', 'options.html']) {
        const page = await ext.context.newPage();
        await page.addInitScript(() => {
          const w = window as unknown as { __writes: number };
          w.__writes = 0;
          for (const area of ['local', 'sync', 'session'] as const) {
            const a = (chrome.storage as any)[area];
            for (const fn of ['set', 'remove', 'clear'] as const) {
              const orig = a[fn].bind(a);
              a[fn] = (...args: unknown[]) => { w.__writes += 1; return orig(...args); };
            }
          }
        });
        await page.goto(`${ext.base}/${path}`);
        counters.push(() => page.evaluate(() => (window as any).__writes));
      }
      const gate = await ext.context.newPage();
      await gate.addInitScript(() => {
        const w = window as unknown as { __writes: number };
        w.__writes = 0;
        const a = chrome.storage.local;
        for (const fn of ['set', 'remove', 'clear'] as const) { const orig = (a as any)[fn].bind(a); (a as any)[fn] = (...args: unknown[]) => { w.__writes += 1; return orig(...args); }; }
      });
      const setId = (await ext.command<{ id: string }>({ t: 'set.upsert', v: 1, set: { name: 'S', mode: 'always', enabled: true, schedules: [], coolingOffSec: 0, requireOverrideReason: false, minReasonLength: 0, maxOverrideDurationMin: 15 } })).data!.id;
      await ext.command({ t: 'rule.add', v: 1, setId, input: 'reddit.test' });
      await gate.goto(sites.url('reddit.test'));
      await gate.waitForSelector('[data-testid=gate]');
      counters.push(() => gate.evaluate(() => (window as any).__writes));
      for (const c of counters) expect(await c()).toBe(0);
      // The worker did write (config, epoch, engine keys), so the counter is meaningful.
      const wrote = await ext.evalSw(async () => (await chrome.storage.local.get(null)) && Object.keys(await chrome.storage.local.get(null)));
      expect(wrote).toContain('engine:epoch');
    });
  });
});
