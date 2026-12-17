import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXT_V11, launchExt, until } from '../harness/ext.ts';
import { startSites } from '../harness/sites.ts';
import { alarmNames, blockHosts, dnrIds, gateRe, localGet, snapshot } from '../s3/kit.ts';

describe('I-UPD-01 extension update keeps state', () => {
  it('a profile with rules, an active override and alarms keeps all of it when 1.1.0 (schema 2, with a migration) replaces 1.0', async () => {
    const sites = await startSites();
    const profile = mkdtempSync(join(tmpdir(), 'locked-upd-'));
    try {
      // ---- v1 ----
      const v1 = await launchExt({ userDataDir: profile });
      let before: { dnr: number[]; alarms: string[]; version: string };
      let overrideId: string;
      try {
        const set = await blockHosts(v1, ['news.test', 'video.test'], { name: 'Deep Work' });
        const sender = { tabId: 4242, incognito: false };
        const g = await v1.evalSw(async (snd) => (await (globalThis as any).__lockedTest.engine.command({ t: 'gate.open', v: 1, originalUrl: 'http://news.test/story' }, snd)).data, sender);
        const ov = await v1.evalSw(
          async (a: { snd: unknown; key: string }) => (await (globalThis as any).__lockedTest.engine.command({ t: 'override.request', v: 1, gateKey: a.key, category: 'quick_lookup', reason: 'Checking the release notes.', durationMin: 15 }, a.snd)),
          { snd: sender, key: g.gateKey as string },
        );
        expect(ov.ok, JSON.stringify(ov.error)).toBe(true);
        const snap1 = await snapshot(v1);
        overrideId = snap1.overrides[0].id;
        expect(snap1.sets[0].id).toBe(set);
        expect((await localGet(v1, 'cfg:v'))['cfg:v']).toBe(1);
        before = { dnr: await dnrIds(v1), alarms: await alarmNames(v1), version: await v1.evalSw(() => chrome.runtime.getManifest().version) };
        expect(before.version).not.toBe('1.1.0');
        expect(before.dnr.length).toBeGreaterThan(1);
      } finally {
        await v1.close();
      }

      // ---- v1.1 on the same profile ----
      // Chrome installs the new version's worker script itself on a real update; loading a different folder over the same profile does not, so drop the cached worker registration and keep everything else (storage, DNR rules, prefs).
      rmSync(join(profile, 'Default', 'Service Worker'), { recursive: true, force: true });
      const v11 = await launchExt({ userDataDir: profile, extDir: EXT_V11 });
      try {
        await until(async () => (await v11.evalSw(() => chrome.runtime.getManifest().version)) === '1.1.0', { label: 'v1.1 manifest' });
        // The first event after an update wakes the worker; whichever it is (onInstalled, a popup, an alarm) reconciles first, and that migrates.
        const snap = await snapshot(v11);
        await until(async () => (await localGet(v11, 'cfg:v'))['cfg:v'] === 2, { label: 'migration stamped the new version', timeoutMs: 10000 });
        expect(snap.readOnly).toBe(false);
        expect(snap.sets.map((s: { name: string }) => s.name)).toEqual(['Deep Work']);
        expect(snap.sets[0].rules).toBe(2);
        expect(snap.overrides.map((o: { id: string }) => o.id), 'the granted override survived the update').toEqual([overrideId!]);
        expect(await dnrIds(v11), 'DNR rules are in force after the update').toEqual(before!.dnr);
        expect((await alarmNames(v11)).sort(), 'alarms are re-derived from state').toEqual(before!.alarms.sort());

        // Enforcement is live under the new version: an unrelated blocked host still redirects to the gate.
        const page = await v11.context.newPage();
        await page.goto(sites.url('video.test', '/clip')).catch(() => undefined);
        await until(() => gateRe(v11).test(page.url()), { label: 'gate after update' });
        // …while the overridden host is let through.
        await page.goto(sites.url('news.test', '/story'));
        expect(page.url()).toContain('news.test');
      } finally {
        await v11.close();
      }
    } finally {
      await sites.close().catch(() => undefined);
    }
  }, 120_000);
});
