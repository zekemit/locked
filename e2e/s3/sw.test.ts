import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXT_TEST, launchExt, sleep, until } from '../harness/ext.ts';
import { startSites } from '../harness/sites.ts';
import { addRule, alarmNames, blockHosts, dnrIds, gateData, gateRe, localGet, mkSet, snapshot, tabUrls, withEnv } from './kit.ts';

const overrideMsg = (gateKey: string, durationMin = 5) => ({ t: 'override.request', v: 1, gateKey, category: 'quick_lookup', reason: '', durationMin });
const send = (page: import('playwright-core').Page, msg: unknown) => page.evaluate((m) => chrome.runtime.sendMessage(m), msg) as Promise<any>;

describe('I-SW-01 cold-start reconcile after SW stop', () => {
  it('the next event rebuilds DNR rules, alarms and the matcher from storage; the hash matches', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test', 'news.test']);
      await mkSet(ext, { name: 'Focus', mode: 'focus_session', sessionEndsAt: Date.now() + 3_600_000 });
      const before = {
        hash: (await localGet(ext, 'engine:dnrHash'))['engine:dnrHash'],
        ids: await dnrIds(ext),
        alarms: await alarmNames(ext),
        rules: await ext.evalSw(async () => JSON.stringify((await chrome.declarativeNetRequest.getDynamicRules()).sort((a, b) => a.id - b.id))),
      };
      expect(before.alarms).toEqual(expect.arrayContaining(['sched:tick', 'stats:rollup']));
      expect(before.alarms.some((n) => n.startsWith('focus:'))).toBe(true);

      // Wipe everything derived, then stop the worker. Only storage.local is left.
      await ext.evalSw(async () => {
        const ids = (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id);
        await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids });
        await chrome.alarms.clearAll();
      });
      expect(await dnrIds(ext)).toEqual([]);
      await ext.stopWorker();

      // Any event wakes it; here the first event is a command from a page.
      const snap = await snapshot(ext);
      expect(snap.sets.length).toBe(2);
      const after = {
        hash: (await localGet(ext, 'engine:dnrHash'))['engine:dnrHash'],
        ids: await dnrIds(ext),
        alarms: (await alarmNames(ext)).filter((n) => !n.startsWith('sched:next')),
        rules: await ext.evalSw(async () => JSON.stringify((await chrome.declarativeNetRequest.getDynamicRules()).sort((a, b) => a.id - b.id))),
      };
      expect(after.hash).toBe(before.hash);
      expect(after.ids).toEqual(before.ids);
      expect(after.rules).toBe(before.rules);
      expect(after.alarms).toEqual(before.alarms.filter((n) => !n.startsWith('sched:next')));
      // The in-memory matcher is back too: the navigation guard works without any DNR rule involved.
      const page = await ext.context.newPage();
      await page.goto(sites.url('reddit.test')).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()));
    });
  });
});

describe('I-SW-02 override expiry survives SW termination', () => {
  it('grant, stop the worker, advance the clock: the allow rule goes and the open tab is swept', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test']);
      const page = await ext.context.newPage();
      const target = sites.url('reddit.test', '/r/rust');
      await page.goto(target).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()));
      const { gateKey } = await gateData(page);
      expect((await send(page, overrideMsg(gateKey))).ok).toBe(true);
      await page.goto(target);
      expect(page.url()).toBe(target);
      const id = (await snapshot(ext)).overrides[0].id as string;
      expect(await alarmNames(ext)).toContain(`ovr:${id}`);

      await ext.stopWorker();
      await snapshot(ext); // wakes the worker; the override is still live
      expect(await dnrIds(ext)).toContain(20000);

      // Six minutes later the expiry alarm fires.
      await ext.evalSw(async (a: string) => { const t = (globalThis as any).__lockedTest; t.advance(6 * 60_000); await t.engine.alarm(`ovr:${a}`); }, id);
      expect(await dnrIds(ext)).not.toContain(20000);
      expect((await localGet(ext, 'ovr:active'))['ovr:active']).toEqual([]);
      await until(async () => (await tabUrls(ext)).some((t) => t.url?.startsWith(`${ext.base}/blocked.html#${target}`)), { label: 'open tab swept to the gate' });
    });
  });
});

describe('I-SW-03 worker killed during cooling-off', () => {
  it('the countdown continues from the persisted start; a grant before the end is rejected, after it accepted', async () => {
    await withEnv(async ({ ext, sites }) => {
      await blockHosts(ext, ['reddit.test'], { coolingOffSec: 20 });
      const page = await ext.context.newPage();
      await page.goto(sites.url('reddit.test')).catch(() => undefined);
      await until(() => gateRe(ext).test(page.url()));
      const first = await gateData(page);
      expect(first.attemptNo).toBe(1);
      const early = await send(page, overrideMsg(first.gateKey));
      expect(early.ok).toBe(false);
      expect(early.error.code).toBe('COOLING_OFF_ACTIVE');

      await ext.stopWorker();
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=gate]').length > 0 && document.querySelector('[data-testid=gate]')!.textContent!.includes('"attemptNo":2'));
      const second = await gateData(page);
      expect(second.coolingEndsAt).toBe(first.coolingEndsAt); // a reload never restarts or shortens the wait
      expect(second.gateKey).toBe(first.gateKey);

      await ext.evalSw(async (endsAt: number) => (globalThis as any).__lockedTest.setOffset(endsAt - 2000 - Date.now()), second.coolingEndsAt);
      const stillEarly = await send(page, overrideMsg(second.gateKey));
      expect(stillEarly.error.code).toBe('COOLING_OFF_ACTIVE');
      await ext.evalSw(async (endsAt: number) => (globalThis as any).__lockedTest.setOffset(endsAt + 100 - Date.now()), second.coolingEndsAt);
      const granted = await send(page, overrideMsg(second.gateKey));
      expect(granted.ok, JSON.stringify(granted)).toBe(true);
    });
  });
});

describe('I-SW-04 browser restart', () => {
  it('expired overrides are pruned, live ones kept, alarms present, rules intact', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'locked-restart-'));
    const sites = await startSites();
    try {
      let ext = await launchExt({ userDataDir });
      await blockHosts(ext, ['reddit.test', 'news.test']);
      const grant = async (host: string) => {
        const page = await ext.context.newPage();
        await page.goto(sites.url(host)).catch(() => undefined);
        await until(() => gateRe(ext).test(page.url()));
        const { gateKey } = await gateData(page);
        expect((await send(page, overrideMsg(gateKey))).ok).toBe(true);
        await page.close();
      };
      await grant('reddit.test');
      await grant('news.test');
      const snap = await snapshot(ext);
      expect(snap.overrides).toHaveLength(2);
      const [a, b] = snap.overrides as Array<{ id: string; dnrAllowRuleId: number; scope: string }>;
      // Make A expire during the downtime; B stays live.
      await ext.evalSw(async (id: string) => {
        const t = (globalThis as any).__lockedTest;
        const cur = (await chrome.storage.local.get('ovr:active'))['ovr:active'] as Array<{ id: string; expiresAt: number }>;
        await t.ports.storage.set('local', { 'ovr:active': cur.map((o) => (o.id === id ? { ...o, expiresAt: Date.now() + 1000 } : o)) });
      }, a!.id);
      const redirectsBefore = (await dnrIds(ext)).filter((i) => i < 20000);
      await ext.close();
      await sleep(2500);

      ext = await launchExt({ userDataDir });
      await until(async () => ((await localGet(ext, 'ovr:active'))['ovr:active'] ?? []).length === 1, { label: 'expired override pruned at startup' });
      const live = (await localGet(ext, 'ovr:active'))['ovr:active'];
      expect(live[0].id).toBe(b!.id);
      const ids = await dnrIds(ext);
      expect(ids.filter((i) => i < 20000)).toEqual(redirectsBefore);
      expect(ids).toContain(b!.dnrAllowRuleId);
      expect(ids).not.toContain(a!.dnrAllowRuleId);
      const names = await alarmNames(ext);
      expect(names).toEqual(expect.arrayContaining(['sched:tick', 'stats:rollup', `ovr:${b!.id}`]));
      expect(names).not.toContain(`ovr:${a!.id}`);
      await ext.close();
    } finally {
      await sites.close();
    }
  });

  it('S-03: use_dynamic_url (shipped in production) survives a browser restart, a reload and a version update, and hides the gate from web pages', async () => {
    const results: Record<string, unknown> = {};
    const userDataDir = mkdtempSync(join(tmpdir(), 'locked-dyn-'));
    const sites = await startSites();
    const gatePage = async (ext: Awaited<ReturnType<typeof launchExt>>, host: string, tag: string) => {
      const page = await ext.context.newPage();
      await page.goto(sites.url(host)).catch(() => undefined);
      const ok = await until(() => gateRe(ext).test(page.url()), { timeout: 5000, label: tag }).then(() => true, () => false);
      const data = ok ? await gateData(page).then((d) => d, () => null) : null;
      const out = { redirected: ok, url: page.url().slice(0, 80), gateOpened: data !== null };
      await page.close();
      return out;
    };
    try {
      let ext = await launchExt({ userDataDir, extDir: EXT_TEST });
      await blockHosts(ext, ['reddit.test']);
      results.firstRun = await gatePage(ext, 'reddit.test', 'first run');
      const probe = await ext.context.newPage();
      await probe.goto(sites.url('other.test'));
      results.staticUrlFetchFromWebPage = await probe.evaluate((base) => fetch(`${base}/blocked.html`).then((r) => r.status, () => 'blocked'), ext.base);
      await probe.close();
      // Layer 2 navigates the tab to the static URL from the worker.
      results.layer2NavigatesStaticUrl = await ext.evalSw(async (base: string) => {
        const tab = await chrome.tabs.create({ url: 'about:blank' });
        await chrome.tabs.update(tab.id as number, { url: `${base}/blocked.html#http://reddit.test/` });
        await new Promise((r) => setTimeout(r, 800));
        const t = await chrome.tabs.get(tab.id as number);
        await chrome.tabs.remove(tab.id as number);
        return t.url?.startsWith(`${base}/`) === true;
      }, ext.base);
      await ext.close();
      await sleep(500);

      ext = await launchExt({ userDataDir, extDir: EXT_TEST });
      results.afterRestart = await gatePage(ext, 'reddit.test', 'after restart');
      await ext.reload();
      results.afterReload = await gatePage(ext, 'reddit.test', 'after reload');
      await ext.close();

      // A version update: same profile, same key (same id), higher version.
      const bumped = join(mkdtempSync(join(tmpdir(), 'locked-bump-')), 'ext');
      mkdirSync(bumped, { recursive: true });
      cpSync(EXT_TEST, bumped, { recursive: true });
      const mf = JSON.parse(readFileSync(join(bumped, 'manifest.json'), 'utf8'));
      mf.version = '0.1.1';
      writeFileSync(join(bumped, 'manifest.json'), JSON.stringify(mf));
      ext = await launchExt({ userDataDir, extDir: bumped });
      results.afterUpdate = await gatePage(ext, 'reddit.test', 'after update');
      await ext.close();
    } finally {
      await sites.close();
      mkdirSync(join(import.meta.dirname, '../results'), { recursive: true });
      writeFileSync(join(import.meta.dirname, '../results/s3-s03.json'), JSON.stringify({ chrome: '158', results }, null, 2));
    }
    expect(results.firstRun).toMatchObject({ redirected: true, gateOpened: true });
    expect(results.afterRestart).toMatchObject({ redirected: true, gateOpened: true });
    expect(results.afterReload).toMatchObject({ redirected: true, gateOpened: true });
    expect(results.afterUpdate).toMatchObject({ redirected: true, gateOpened: true });
    expect(results.staticUrlFetchFromWebPage).toBe('blocked');
    expect(results.layer2NavigatesStaticUrl).toBe(true);
  });
});

describe('I-SW-05 listeners register synchronously at top level', () => {
  it('a cold worker woken by a webNavigation event handles it', async () => {
    await withEnv(async ({ ext, sites }) => {
      const setId = await mkSet(ext);
      await addRule(ext, setId, 'app.test/shorts');
      const page = await ext.context.newPage();
      await page.goto(sites.url('app.test', '/home'));
      await ext.stopWorker();
      // The first event after the stop is history.pushState: only a listener registered during the worker's first turn can catch it.
      await page.evaluate(() => (window as any).go('/shorts/abc'));
      await until(() => gateRe(ext).test(page.url()), { timeout: 5000, label: 'pushState into a blocked path handled by a cold worker' });
      expect(page.url()).toBe(`${ext.base}/blocked.html#${sites.url('app.test', '/shorts/abc')}`);
    });
  });
});

describe('I-SW-06 command mutex', () => {
  const rulesOf = async (ext: Awaited<ReturnType<typeof launchExt>>) => {
    const snap = await snapshot(ext);
    const setId = snap.sets[0].id as string;
    const rules = (await localGet(ext, `cfg:rules:${setId}`))[`cfg:rules:${setId}`] as Array<{ id: string; pattern: string }>;
    return { rules, hash: (await localGet(ext, 'engine:dnrHash'))['engine:dnrHash'] as string, dnr: await dnrIds(ext) };
  };
  const hosts = Array.from({ length: 20 }, (_, i) => `concurrent-${String(i).padStart(2, '0')}.test`);

  it('20 concurrent mutations serialise: no lost update, no duplicate ids, same final state as sequential', async () => {
    let concurrent: Awaited<ReturnType<typeof rulesOf>>;
    let sequential: Awaited<ReturnType<typeof rulesOf>>;
    await withEnv(async ({ ext }) => {
      const setId = await mkSet(ext);
      const page = await ext.context.newPage();
      await page.goto(`${ext.base}/options.html`);
      const replies = await page.evaluate((a) => Promise.all([...a.hosts.map((h) => chrome.runtime.sendMessage({ t: 'rule.add', v: 1, setId: a.setId, input: h })), chrome.runtime.sendMessage({ t: 'prefs.set', v: 1, prefs: { distractionCostSec: 123 } })]), { hosts, setId });
      expect((replies as any[]).every((r) => r.ok)).toBe(true);
      concurrent = await rulesOf(ext);
    });
    await withEnv(async ({ ext }) => {
      const setId = await mkSet(ext);
      for (const h of hosts) await addRule(ext, setId, h);
      await ext.command({ t: 'prefs.set', v: 1, prefs: { distractionCostSec: 123 } });
      sequential = await rulesOf(ext);
    });
    expect(concurrent!.rules).toHaveLength(20);
    expect(new Set(concurrent!.rules.map((r) => r.id)).size).toBe(20);
    expect(concurrent!.rules.map((r) => r.pattern).sort()).toEqual(hosts);
    expect(new Set(concurrent!.dnr).size).toBe(concurrent!.dnr.length);
    expect(concurrent!.hash).toBe(sequential!.hash);
    expect(concurrent!.dnr).toEqual(sequential!.dnr);
  });
});
