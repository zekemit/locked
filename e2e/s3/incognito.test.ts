import { describe, expect, it } from 'vitest';
import { evalInTarget, until } from '../harness/ext.ts';
import { blockHosts, localGet, tabUrls, withEnv } from './kit.ts';

const PORT = 9433;

describe('I-INC-02 incognito allowed (spanning)', () => {
  it('rules apply in an incognito window; a spanning extension cannot render its gate there (platform rule), so the site never loads', async () => {
    await withEnv(
      async ({ ext, sites }) => {
        await ext.allowIncognito();
        await blockHosts(ext, ['reddit.test']);
        const target = sites.url('reddit.test', '/r/private-thing?token=secret');
        await ext.evalSw(async (u: string) => { await chrome.windows.create({ url: u, incognito: true }); }, target);
        const gateTab = await until(async () => (await tabUrls(ext)).find((t) => t.incognito && t.url?.startsWith(`${ext.base}/blocked.html#`)), { timeout: 10000, label: 'incognito tab redirected' });
        expect(gateTab.url).toBe(`${ext.base}/blocked.html#${target}`);
        // Chrome documents that a "spanning" extension cannot load its own pages into the main frame of an incognito tab:
        // the visible result is Chrome's own error page, never the blocked site (fail closed).
        const text = (await evalInTarget(PORT, `${ext.base}/blocked.html`, 'document.body.innerText')) as string;
        expect(text).toContain('ERR_BLOCKED_BY_CLIENT');
        expect(text).not.toContain('SITE reddit.test');
      },
      { debugPort: PORT },
    );
  });

  it('engine: an incognito attempt and override keep no URL anywhere and still count in stats', async () => {
    await withEnv(async ({ ext, sites }) => {
      const setId = await blockHosts(ext, ['reddit.test']);
      const target = sites.url('reddit.test', '/r/private-thing?token=secret');
      // The command path with the sender fields Chrome would supply for an incognito tab.
      const out = await ext.evalSw(
        async (a: { url: string }) => {
          const t = (globalThis as any).__lockedTest;
          const sender = { tabId: 4242, incognito: true };
          const opened = await t.engine.command({ t: 'gate.open', v: 1, originalUrl: a.url }, sender);
          const granted = await t.engine.command({ t: 'override.request', v: 1, gateKey: opened.data.gateKey, category: 'quick_lookup', reason: '', durationMin: 5 }, sender);
          return { opened, granted };
        },
        { url: target },
      );
      expect(out.opened.ok, JSON.stringify(out.opened)).toBe(true);
      expect(out.granted.ok, JSON.stringify(out.granted)).toBe(true);
      const all = await localGet(ext, null);
      const logKey = Object.keys(all).find((k) => /^log:\d{4}-\d{2}$/.test(k)) as string;
      const entries = all[logKey] as Array<{ attemptedUrl: string; incognito: boolean; domain: string; setId: string }>;
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ attemptedUrl: '', incognito: true, domain: 'reddit.test', setId });
      expect(JSON.stringify(all)).not.toContain('token=secret');
      const statsKey = Object.keys(all).filter((k) => /^stats:\d{4}-\d{2}-\d{2}$/.test(k)).sort().at(-1) as string;
      const stats = all[statsKey] as { blockedAttempts: number; overrideCount: number };
      expect(stats.blockedAttempts).toBeGreaterThanOrEqual(1);
      expect(stats.overrideCount).toBe(1);
    });
  });
});
