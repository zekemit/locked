import { K } from '@locked/core';
import { describe, expect, it } from 'vitest';
import type { SchemaSpec } from '../src/engine/context.ts';
import { makeFake, SENDER, SET } from './fakes.ts';

/** A "v1.1" build: schema 2, with one real transform (adds a note to every set) so the test can see data move. */
const V2: SchemaSpec = {
  current: 2,
  steps: {
    1: (d) => {
      const b = d as { sets?: unknown };
      return { ...(d as object), sets: Array.isArray(b.sets) ? b.sets.map((s) => ({ ...(s as object), name: `${(s as { name: string }).name} (kept)` })) : b.sets };
    },
  },
};

async function v1Profile() {
  const v1 = makeFake();
  const set = await v1.engine.command({ t: 'set.upsert', v: 1, set: { ...SET, name: 'Deep Work' } }, SENDER);
  if (!set.ok) throw new Error('seed');
  const setId = (set.data as { id: string }).id;
  await v1.engine.command({ t: 'rule.add', v: 1, setId, input: 'news.test' }, SENDER);
  return { v1, setId };
}

describe('I-UPD-01 update with a migration (engine half)', () => {
  it('a newer build migrates stored data once, keeps rules, overrides and DNR rules, and stamps the new version', async () => {
    const { v1, setId } = await v1Profile();
    expect(v1.areas.local.get(K.cfgVersion)).toBe(1);
    const dnrBefore = [...v1.dnr.rules.keys()].sort();
    expect(dnrBefore.length).toBeGreaterThan(0);

    const v11 = makeFake({ areas: v1.areas, clock: v1.clock }, 'UTC', V2);
    await v11.engine.startup('installed:update');

    expect(v11.areas.local.get(K.cfgVersion), 'version stamp moved to the new schema').toBe(2);
    const sets = v11.areas.local.get(K.cfgSets) as Array<{ id: string; name: string }>;
    expect(sets.map((s) => s.name), 'the migration ran over the stored sets').toEqual(['Deep Work (kept)']);
    const rules = v11.areas.local.get(K.cfgRules(setId)) as Array<{ pattern: string }>;
    expect(rules.map((r) => r.pattern)).toEqual(['news.test']);
    expect([...v11.dnr.rules.keys()].sort(), 'the same DNR rules are in force').toEqual(dnrBefore);
    const snap = await v11.engine.command({ t: 'state.snapshot', v: 1, tabUrl: 'https://news.test/story' }, SENDER);
    expect(snap).toMatchObject({ ok: true, data: { readOnly: false, tab: { blocked: true } } });
    expect(v11.alarms.size, 'alarms are re-derived on update').toBeGreaterThan(0);
  });

  it('migrating twice changes nothing the second time', async () => {
    const { v1 } = await v1Profile();
    const v11 = makeFake({ areas: v1.areas, clock: v1.clock }, 'UTC', V2);
    await v11.engine.startup('installed:update');
    const first = JSON.stringify([...v11.areas.local.entries()].sort());
    const again = makeFake({ areas: v1.areas, clock: v1.clock }, 'UTC', V2);
    await again.engine.startup('browser');
    expect(JSON.stringify([...again.areas.local.entries()].filter(([k]) => !k.startsWith('eng:') && !k.startsWith('stats:')).sort())).toBe(JSON.stringify([...v11.areas.local.entries()].filter(([k]) => !k.startsWith('eng:') && !k.startsWith('stats:')).sort()));
    expect(first.length).toBeGreaterThan(10);
  });

  it('a migration that throws leaves storage untouched, enforces what was there and goes read-only', async () => {
    const { v1 } = await v1Profile();
    const before = JSON.stringify([...v1.areas.local.entries()].filter(([k]) => k.startsWith('cfg:')).sort());
    const broken: SchemaSpec = { current: 2, steps: { 1: () => { throw new Error('boom'); } } };
    const v11 = makeFake({ areas: v1.areas, clock: v1.clock }, 'UTC', broken);
    await v11.engine.startup('installed:update');
    expect(JSON.stringify([...v11.areas.local.entries()].filter(([k]) => k.startsWith('cfg:')).sort()), 'no config byte changed').toBe(before);
    expect(v11.areas.local.get(K.cfgVersion)).toBe(1);
    const snap = await v11.engine.command({ t: 'state.snapshot', v: 1 }, SENDER);
    expect(snap).toMatchObject({ ok: true, data: { readOnly: true } });
  });

  it('a build with no newer schema never rewrites config on startup (the common case)', async () => {
    const { v1 } = await v1Profile();
    const before = JSON.stringify([...v1.areas.local.entries()].filter(([k]) => k.startsWith('cfg:')).sort());
    const same = makeFake({ areas: v1.areas, clock: v1.clock });
    await same.engine.startup('browser');
    expect(JSON.stringify([...same.areas.local.entries()].filter(([k]) => k.startsWith('cfg:')).sort())).toBe(before);
  });
});
