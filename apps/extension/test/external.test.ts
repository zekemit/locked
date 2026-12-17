import { K } from '@locked/core';
import { describe, expect, it } from 'vitest';
import { HUB_ORIGIN, RATE_LIMIT, type ExternalHost } from '../src/engine/external.ts';
import { makeFake, SENDER, SET } from './fakes.ts';

const HUB = { origin: HUB_ORIGIN, frameId: 0 } as const;
const PING = { type: 'PING_EXTENSION', protocol: 1 } as const;

function host(over: Partial<ExternalHost> = {}): ExternalHost & { opened: string[] } {
  const opened: string[] = [];
  return { opened, incognitoAllowed: async () => false, openDashboard: async (r) => void opened.push(`dash:${r}`), openProposal: async (id) => void opened.push(`propose:${id}`), ...over };
}

describe('I-EXT-01 origin check (engine half)', () => {
  it('accepts the hub top frame and rejects every other origin or frame before parsing', async () => {
    const f = makeFake();
    const h = host();
    expect(await f.engine.external(PING, HUB, h)).toMatchObject({ ok: true, protocol: 1, version: '0.0.0-test', incognitoAllowed: false });
    for (const sender of [
      { origin: 'https://evil.example', frameId: 0 },
      { origin: 'https://locked.innocloud.net.evil.example', frameId: 0 },
      { origin: 'http://locked.innocloud.net', frameId: 0 },
      { origin: 'https://sub.locked.innocloud.net', frameId: 0 },
      { origin: undefined, frameId: 0 },
      { origin: HUB_ORIGIN, frameId: 3 },
      { origin: HUB_ORIGIN, frameId: undefined },
    ]) {
      expect(await f.engine.external(PING, sender, h), JSON.stringify(sender)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
    // A rejected sender consumes none of the hub's allowance and is rejected even for garbage bodies (no parse happens first).
    expect(await f.engine.external({ not: 'valid' }, { origin: 'https://evil.example', frameId: 0 }, h)).toMatchObject({ error: { code: 'FORBIDDEN' } });
  });
});

describe('I-EXT-02 Zod rejection and rate limit (engine half)', () => {
  it('malformed payloads get a typed error with no stack, unknown fields are refused, and oversize bodies too', async () => {
    const f = makeFake();
    const h = host();
    const bad: unknown[] = [null, 'PING', 42, {}, { type: 'PING_EXTENSION' }, { type: 'PING_EXTENSION', protocol: 2 }, { ...PING, extra: 1 }, { type: 'NOPE', protocol: 1 }, { type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '90d' }, { type: 'PROPOSE_PRESET', protocol: 1, presetId: '../x' }, { ...PING, pad: 'x'.repeat(5000) }];
    for (const raw of bad) {
      const r = await f.engine.external(raw, HUB, h);
      expect(r, JSON.stringify(raw)?.slice(0, 60)).toMatchObject({ ok: false, protocol: 1, error: { code: 'INVALID_INPUT' } });
      expect(JSON.stringify(r)).not.toMatch(/stack|\bat \w+.*\(|\.ts:\d+/);
    }
  });
  it(`the ${RATE_LIMIT.max + 1}st message inside a minute is rejected, and the window slides`, async () => {
    const f = makeFake();
    const h = host();
    for (let i = 0; i < RATE_LIMIT.max; i++) expect((await f.engine.external(PING, HUB, h)).ok, `message ${i + 1}`).toBe(true);
    expect(await f.engine.external(PING, HUB, h)).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
    f.clock.now += 61_000;
    expect((await f.engine.external(PING, HUB, h)).ok).toBe(true);
  });
  it('the limit survives a service worker restart (it lives in session storage)', async () => {
    const f = makeFake();
    const h = host();
    for (let i = 0; i < RATE_LIMIT.max; i++) await f.engine.external(PING, HUB, h);
    const reborn = makeFake({ areas: f.areas, clock: f.clock });
    expect(await reborn.engine.external(PING, HUB, h)).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(f.areas.session.has(K.extRateLimit)).toBe(true);
  });
  it('OPEN_EXTENSION_DASHBOARD is limited to one per 10 seconds', async () => {
    const f = makeFake();
    const h = host();
    const open = { type: 'OPEN_EXTENSION_DASHBOARD', protocol: 1, route: 'journal' } as const;
    expect((await f.engine.external(open, HUB, h)).ok).toBe(true);
    expect(await f.engine.external(open, HUB, h)).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    f.clock.now += 10_001;
    expect((await f.engine.external(open, HUB, h)).ok).toBe(true);
    expect(h.opened).toEqual(['dash:journal', 'dash:journal']);
  });
});

describe('I-EXT-04 PROPOSE_PRESET never mutates rules (engine half)', () => {
  it('opens the in-extension confirmation and creates no set or rule', async () => {
    const f = makeFake();
    const h = host();
    await f.engine.ready();
    const before = JSON.stringify([...f.areas.local]);
    expect(await f.engine.external({ type: 'PROPOSE_PRESET', protocol: 1, presetId: 'deep-work' }, HUB, h)).toMatchObject({ ok: true, pending: true });
    expect(h.opened).toEqual(['propose:deep-work']);
    expect(JSON.stringify([...f.areas.local])).toBe(before);
    expect(f.dnr.rules.size).toBe(0);
  });
  it('an unknown preset id is refused and opens nothing', async () => {
    const f = makeFake();
    const h = host();
    expect(await f.engine.external({ type: 'PROPOSE_PRESET', protocol: 1, presetId: 'no-such-preset' }, HUB, h)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(h.opened).toEqual([]);
  });
});

describe('I-EXT-05 analytics summary privacy (engine half)', () => {
  async function seeded(share: boolean) {
    const f = makeFake();
    await f.engine.ready();
    const up = await f.engine.command({ t: 'set.upsert', v: 1, set: { ...SET, name: 'Work' } }, SENDER);
    if (!up.ok) throw new Error('set');
    const id = (up.data as { id: string }).id;
    await f.engine.command({ t: 'rule.add', v: 1, setId: id, input: 'secret-site.example' }, SENDER);
    await f.engine.command({ t: 'prefs.set', v: 1, prefs: { shareTopDomains: share } }, SENDER);
    const today = f.ports.env.clock().parts(f.clock.now).dateKey;
    await f.ports.storage.set('local', { [K.stats(today)]: { dateKey: today, blockedAttempts: 4, overrideCount: 1, overrideMinutesGranted: 5, estimatedSecondsSaved: 900, hourlyBlocks: new Array(24).fill(0).map((_, h) => (h === 9 ? 4 : 0)), domainBlocks: { 'secret-site.example': 4 }, overrideCategoryCounts: { urgent_work: 1 }, setTimeSpentSec: {}, domainTimeSpentSec: {} } });
    return f;
  }
  it('by default the response holds counts only: no hostnames, no URLs', async () => {
    const f = await seeded(false);
    const r = await f.engine.external({ type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '7d' }, HUB, host());
    expect(r).toMatchObject({ ok: true, protocol: 1, totals: { blockedAttempts: 4 } });
    const json = JSON.stringify(r);
    expect(json).not.toContain('secret-site');
    expect(json).not.toMatch(/https?:|\.example|\.com/);
    expect('topDomains' in r).toBe(false);
  });
  it('with shareTopDomains on, the top domains are included', async () => {
    const f = await seeded(true);
    const r = await f.engine.external({ type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '30d' }, HUB, host());
    expect(r).toMatchObject({ ok: true, topDomains: [{ domain: 'secret-site.example', blocks: 4 }] });
  });
});
