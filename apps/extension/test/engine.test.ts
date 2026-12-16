import { describe, expect, it } from 'vitest';
import { makeFake, SENDER, SET, tab } from './fakes.ts';

const cmd = (f: ReturnType<typeof makeFake>, c: Record<string, unknown>, sender: { tabId: number | null; incognito: boolean } = SENDER) => f.engine.command({ v: 1, ...c }, sender);

async function withRule(f: ReturnType<typeof makeFake>, over: Record<string, unknown> = {}, host = 'reddit.com') {
  const s = (await cmd(f, { t: 'set.upsert', set: { ...SET, ...over } })) as { ok: true; data: { id: string } };
  expect(s.ok).toBe(true);
  const r = await cmd(f, { t: 'rule.add', setId: s.data.id, input: host });
  expect(r.ok).toBe(true);
  return s.data.id;
}

describe('single-writer mutex (I-SW-06)', () => {
  it('concurrent commands run one at a time and every rule survives', async () => {
    const f = makeFake();
    const setId = await withRule(f);
    const hosts = Array.from({ length: 12 }, (_, i) => `site${i}.example`);
    const results = await Promise.all(hosts.map((h) => cmd(f, { t: 'rule.add', setId, input: h })));
    expect(results.every((r) => r.ok)).toBe(true);
    const snap = (await cmd(f, { t: 'state.snapshot' })) as { ok: true; data: { sets: Array<{ rules: number }> } };
    expect(snap.data.sets[0]!.rules).toBe(13); // no lost update
    expect((f.areas.local.get(`cfg:rules:${setId}`) as unknown[]).length).toBe(13);
  });

  it('a failing command does not wedge the queue', async () => {
    const f = makeFake();
    const [bad, good] = await Promise.all([cmd(f, { t: 'rule.add', setId: 'doesnotexist', input: 'a.com' }), cmd(f, { t: 'set.upsert', set: SET })]);
    expect(bad.ok).toBe(false);
    expect(good.ok).toBe(true);
  });
});

describe('reconcile (I-DNR, I-SW-01)', () => {
  it('a second reconcile with unchanged state touches nothing', async () => {
    const f = makeFake();
    await withRule(f);
    const updates = f.dnr.updates;
    const alarms = JSON.stringify([...f.alarms]);
    const r = await f.engine.reconcile('again');
    expect(r.changed).toBe(false);
    expect(f.dnr.updates).toBe(updates);
    expect(JSON.stringify([...f.alarms])).toBe(alarms);
  });

  it('a cold engine on the same storage rebuilds wiped rules and alarms with the same hash', async () => {
    const f = makeFake();
    await withRule(f);
    const hash = f.areas.local.get('engine:dnrHash');
    const ids = [...f.dnr.rules.keys()].sort();
    const second = makeFake({ areas: f.areas, clock: f.clock });
    await second.engine.ready();
    expect([...second.dnr.rules.keys()].sort()).toEqual(ids);
    expect(second.areas.local.get('engine:dnrHash')).toBe(hash);
    expect([...second.alarms.keys()]).toEqual(expect.arrayContaining(['sched:tick', 'stats:rollup']));
  });

  it('a rejected update leaves the previous rules in place and marks the engine degraded', async () => {
    const f = makeFake();
    await withRule(f);
    const before = [...f.dnr.rules.keys()].sort();
    f.dnr.failNext = true;
    await cmd(f, { t: 'rule.add', setId: [...f.areas.local.keys()].find((k) => k.startsWith('cfg:rules:'))!.slice('cfg:rules:'.length), input: 'x.example' });
    expect([...f.dnr.rules.keys()].sort()).toEqual(before);
    expect(f.areas.local.get('engine:degraded')).toMatchObject({ reason: 'dnr_update_failed' });
  });
});

describe('Layer 2 navigation guard', () => {
  it('redirects a blocked URL to the gate and leaves its own pages and other sites alone', async () => {
    const f = makeFake();
    await withRule(f, {}, 'reddit.com');
    await f.engine.ready();
    expect(await f.engine.navigation(5, 'https://www.reddit.com/r/x')).toBe('redirected');
    expect(f.navigated[0]?.url).toBe('chrome-extension://fakeextensionid/blocked.html#https://www.reddit.com/r/x');
    expect(await f.engine.navigation(5, 'https://example.com/')).toBe('allowed');
    expect(await f.engine.navigation(5, 'chrome-extension://fakeextensionid/blocked.html#https://reddit.com/')).toBe('allowed');
    expect(await f.engine.navigation(5, 'chrome-extension://fakeextensionid/options.html#reddit.com')).toBe('allowed');
  });

  it('sweep redirects only matching open tabs', async () => {
    const f = makeFake();
    await withRule(f, {}, 'reddit.com');
    f.tabs.push(tab(1, 'https://reddit.com/a'), tab(2, 'https://example.com/'), tab(3, undefined as unknown as string));
    expect(await f.engine.sweep()).toBe(1);
    expect(f.navigated.map((n) => n.tabId)).toEqual([1]);
  });
});

describe('weakening edits need the cooling-off (D11)', () => {
  it('removing a rule returns FRICTION_REQUIRED, then applies after the wait when repeated', async () => {
    const f = makeFake();
    const setId = await withRule(f, { coolingOffSec: 30 });
    const ruleId = (f.areas.local.get(`cfg:rules:${setId}`) as Array<{ id: string }>)[0]!.id;
    const first = await cmd(f, { t: 'rule.remove', ruleId });
    expect(first).toMatchObject({ ok: false, error: { code: 'FRICTION_REQUIRED' } });
    f.clock.now += 10_000;
    expect(await cmd(f, { t: 'rule.remove', ruleId })).toMatchObject({ ok: false, error: { code: 'FRICTION_REQUIRED' } });
    f.clock.now += 21_000;
    expect((await cmd(f, { t: 'rule.remove', ruleId })).ok).toBe(true);
  });

  it('adding a rule (strengthening) never waits', async () => {
    const f = makeFake();
    const setId = await withRule(f, { coolingOffSec: 60 });
    expect((await cmd(f, { t: 'rule.add', setId, input: 'news.example' })).ok).toBe(true);
  });
});

describe('D20 protected hosts', () => {
  it('rule.add google.com is refused with exact-host suggestions the UI can offer', async () => {
    const f = makeFake();
    const setId = await withRule(f);
    const r = await cmd(f, { t: 'rule.add', setId, input: 'google.com' });
    expect(r).toMatchObject({ ok: false, error: { code: 'PROTECTED_HOST' } });
    expect((r as unknown as { error: { suggestions?: Array<{ pattern: string }> } }).error.suggestions?.map((s) => s.pattern)).toContain('www.google.com');
  });
});
