import { K } from '@locked/core';
import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/ui/data.ts';
import { toCsv } from '../src/ui/options/Journal.tsx';
import { parseRoute } from '../src/ui/options/Options.tsx';
import { offerFor } from '../src/engine/offer.ts';
import { derivePopupState } from '../src/ui/popup/popupState.ts';
import { MIN_SYNC_WRITE_GAP_MS } from '../src/engine/syncMirror.ts';
import { makeFake, SENDER, SET } from './fakes.ts';

const OWN = 'chrome-extension://abc/';
const tabOf = (url: string): Snapshot['tab'] => ({ blocked: false, reason: 'no_match', ...(offerFor(url) ? { offer: offerFor(url)! } : {}) });
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  now: 1,
  readOnly: false,
  degraded: null,
  sets: [],
  prefs: { theme: 'system', distractionCostSec: 300, idleSeconds: 60, shareTopDomains: false, onboardingDone: false },
  overrides: [],
  today: { blockedAttempts: 0, overrideCount: 0, estimatedSecondsSaved: 0 },
  tab: { blocked: false, reason: 'no_match' },
  ...over,
});

describe('V-STA-01 popup state derivation (pure)', () => {
  it('a tab whose URL Chrome hides (tab.url undefined) is restricted, never guessed', () => {
    expect(derivePopupState(undefined, OWN, snap())).toEqual({ kind: 'restricted', why: 'no_url' });
    expect(derivePopupState('', OWN, snap())).toEqual({ kind: 'restricted', why: 'no_url' });
  });
  it('chrome:// pages, about:blank and Locked pages are restricted', () => {
    expect(derivePopupState('chrome://extensions', OWN, snap())).toMatchObject({ kind: 'restricted', why: 'not_web' });
    expect(derivePopupState('about:blank', OWN, snap())).toMatchObject({ kind: 'restricted', why: 'not_web' });
    expect(derivePopupState(`${OWN}options.html`, OWN, snap())).toMatchObject({ kind: 'restricted', why: 'own_page' });
  });
  it('shows loading until the engine answers', () => {
    expect(derivePopupState('https://example.com/', OWN, null)).toEqual({ kind: 'loading' });
  });
  it('a normal site is ready and the target drops www (the worker decides the offer)', () => {
    expect(offerFor('https://www.example.com/a')).toEqual({ kind: 'ready', host: 'www.example.com', target: 'example.com', exactHost: false, caption: 'subdomains' });
    expect(derivePopupState('https://www.example.com/a', OWN, snap({ tab: tabOf('https://www.example.com/a') }))).toMatchObject({ kind: 'ready', host: 'www.example.com', target: 'example.com', exactHost: false, caption: 'subdomains' });
  });
  it('an IP address or localhost is blocked as that exact address only', () => {
    expect(offerFor('http://192.168.1.5:3000/')).toMatchObject({ kind: 'ready', caption: 'exact' });
    expect(offerFor('http://localhost:5173/')).toMatchObject({ kind: 'ready', caption: 'exact' });
  });
  it('a protected ancestor offers the exact host (D20) while an unblockable page is protected', () => {
    expect(offerFor('https://www.google.com/search')).toMatchObject({ kind: 'ready', target: 'www.google.com', exactHost: true });
    expect(derivePopupState('https://chrome.google.com/webstore', OWN, snap({ tab: { blocked: false, reason: 'protected' } }))).toMatchObject({ kind: 'protected' });
    expect(offerFor('http://intranet/')).toMatchObject({ kind: 'unblockable' });
  });
  it('non-web URLs have no offer, and a snapshot with no offer degrades to a plain message, never a guess', () => {
    expect(offerFor('chrome://extensions')).toBeUndefined();
    expect(offerFor('not a url')).toBeUndefined();
    expect(derivePopupState('https://example.com/', OWN, snap())).toMatchObject({ kind: 'unblockable' });
  });
  it('blocked and overridden come from the engine decision', () => {
    expect(derivePopupState('https://news.test/', OWN, snap({ tab: { blocked: true, scope: 'news.test' } }))).toMatchObject({ kind: 'blocked' });
    const ov = { id: 'AAAAAAAAAAAA', domain: 'news.test', scope: 'news.test', ruleId: 'r', setId: 's', grantedAt: 1, expiresAt: 9, dnrAllowRuleId: 20000 };
    expect(derivePopupState('https://news.test/', OWN, snap({ tab: { blocked: false, reason: 'overridden' }, overrides: [ov] }))).toMatchObject({ kind: 'override' });
  });
});

describe('dashboard helpers', () => {
  it('routes hash paths and falls back to the overview', () => {
    expect(parseRoute('#/sets/AAAAAAAAAAAA')).toEqual({ page: 'sets', param: 'AAAAAAAAAAAA' });
    expect(parseRoute('#/journal')).toEqual({ page: 'journal', param: null });
    expect(parseRoute('#/nope')).toEqual({ page: 'overview', param: null });
    expect(parseRoute('')).toEqual({ page: 'overview', param: null });
  });
  it('CSV cells that start like a formula are neutralised and quotes are doubled', () => {
    const csv = toCsv([{ id: 'AAAAAAAAAAAA', timestamp: 0, domain: '=HYPERLINK("x")', attemptedUrl: '', ruleId: '', setId: '', category: 'other', reason: '+1, "ok"', durationMin: 5, coolingOffCompletedSec: 15, incognito: false }]);
    const row = csv.split('\r\n')[1] ?? '';
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).toContain(`"'+1, ""ok"""`);
  });
});

const bigRules = (setId: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${String(i).padStart(11, '0')}`, setId, pattern: `a-very-long-host-name-to-fill-the-sync-quota-${i}.example-domain.com`, matchType: 'domain', includeSubdomains: true, enabled: true, createdAt: 1 }));

describe('I-STO-01 sync mirror pauses near the quota and stays under the write budget', () => {
  it('an oversized config pauses the mirror, writes nothing to sync, and local keeps working', async () => {
    const f = makeFake();
    const s = (await f.engine.command({ v: 1, t: 'set.upsert', set: { ...SET } }, SENDER)) as { ok: true; data: { id: string } };
    const syncBefore = JSON.stringify([...f.areas.sync]);
    f.areas.local.set(`cfg:rules:${s.data.id}`, bigRules(s.data.id, 3000));
    const status = await f.engine.mirror(true);
    expect(status).toMatchObject({ state: 'paused', reason: 'quota' });
    expect(JSON.stringify([...f.areas.sync])).toBe(syncBefore); // nothing was written after the pause
    expect(f.areas.local.get('engine:sync')).toMatchObject({ state: 'paused', reason: 'quota' });
    // local still accepts changes
    const r = await f.engine.command({ v: 1, t: 'prefs.set', prefs: { theme: 'dark' } }, SENDER);
    expect(r.ok).toBe(true);
    expect(f.areas.local.get(K.cfgPrefs)).toMatchObject({ theme: 'dark' });
    expect(JSON.stringify([...f.areas.sync])).toBe(syncBefore);
  });

  it('a burst of commands writes sync at most once per gap, far under 60 a minute', async () => {
    const f = makeFake();
    let writes = 0;
    const set = f.ports.storage.set;
    f.ports.storage.set = async (area, items) => {
      if (area === 'sync') writes += 1;
      return set(area, items);
    };
    const s = (await f.engine.command({ v: 1, t: 'set.upsert', set: { ...SET } }, SENDER)) as { ok: true; data: { id: string } };
    for (let i = 0; i < 40; i++) {
      await f.engine.command({ v: 1, t: 'rule.add', setId: s.data.id, input: `site-${i}.example` }, SENDER);
      f.clock.now += 500; // 20 s of activity in 40 commands
    }
    const seconds = (40 * 500) / 1000;
    expect(writes).toBeLessThanOrEqual(Math.ceil((seconds * 1000) / MIN_SYNC_WRITE_GAP_MS) + 1);
    expect(writes).toBeGreaterThan(0);
    expect((writes / seconds) * 60).toBeLessThan(60);
  });

  it('an unchanged config is not rewritten', async () => {
    const f = makeFake();
    await f.engine.command({ v: 1, t: 'set.upsert', set: { ...SET } }, SENDER);
    const first = await f.engine.mirror(true);
    f.clock.now += 60_000;
    const second = await f.engine.mirror();
    expect(second.rev).toBe(first.rev);
  });
});

describe('I-STO-03 a weakening edit leaves a journal entry (engine half)', () => {
  it('disabling a set after the cooling-off writes kind=edit to the same journal as overrides', async () => {
    const f = makeFake();
    const s = (await f.engine.command({ v: 1, t: 'set.upsert', set: { ...SET, coolingOffSec: 20 } }, SENDER)) as { ok: true; data: { id: string } };
    const first = await f.engine.command({ v: 1, t: 'set.setEnabled', setId: s.data.id, enabled: false }, SENDER);
    expect(first).toMatchObject({ ok: false, error: { code: 'FRICTION_REQUIRED' } });
    f.clock.now += 21_000;
    expect((await f.engine.command({ v: 1, t: 'set.setEnabled', setId: s.data.id, enabled: false }, SENDER)).ok).toBe(true);
    const logs = [...f.areas.local].filter(([k]) => k.startsWith('log:')).flatMap(([, v]) => v as Array<{ kind?: string; reason: string }>);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ kind: 'edit' });
    expect(logs[0]?.reason).toMatch(/Turned off a block set/);
  });
});
