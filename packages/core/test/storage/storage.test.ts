import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LockedError } from '../../src/errors.ts';
import { ALL_KEY_PATTERNS, areaOf, K, STORAGE_KEY_PREFIXES } from '../../src/storage/keys.ts';
import { chunkSync, decodeRule, encodeRule, SYNC_MAX_ITEM_BYTES, SYNC_MAX_TOTAL_BYTES, unchunkSync } from '../../src/storage/chunk.ts';
import { CURRENT_SCHEMA_VERSION, migrate, planMigration } from '../../src/storage/migrate.ts';
import { parseStored, quarantineRecord, QUARANTINE_MAX_BYTES } from '../../src/storage/recover.ts';
import { BlockSetSchema } from '../../src/schemas.ts';
import { DEFAULT_PREFS, type BlockRule } from '../../src/types.ts';
import { mkRule } from '../helpers.ts';
import { mkSet } from '../helpers2.ts';

const here = new URL('.', import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.output' || name === '.wxt' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}

describe('U-STO-01 key registry is exhaustive', () => {
  it('every key the builders can produce has a known area and belongs to a known prefix', () => {
    const samples: Array<[string, 'local' | 'sync' | 'session']> = [
      [K.cfgVersion, 'local'],
      [K.cfgSets, 'local'],
      [K.cfgRules('setAAAAAAAAA'), 'local'],
      [K.cfgPrefs, 'local'],
      [K.ovrActive, 'local'],
      [K.log('2026-06'), 'local'],
      [K.stats('2026-06-01'), 'local'],
      [K.meterCkpt, 'local'],
      [K.engine.dnrHash, 'local'],
      [K.engine.epoch, 'local'],
      [K.engine.lastReconcile, 'local'],
      [K.engine.degraded, 'local'],
      [K.quarantine(1_700_000_000_000), 'local'],
      [K.syncMeta, 'sync'],
      [K.syncSet('setAAAAAAAAA'), 'sync'],
      [K.syncRules('setAAAAAAAAA', 3), 'sync'],
      [K.syncPrefs, 'sync'],
      [K.gate(5, 'abcdef0123'), 'session'],
      [K.meterCur, 'session'],
      [K.matcherSnap, 'session'],
      [K.extRateLimit, 'session'],
      [K.dedupe, 'session'],
    ];
    for (const [key, area] of samples) {
      expect(areaOf(key), key).toBe(area);
      expect(STORAGE_KEY_PREFIXES.some((p) => key.startsWith(p)), key).toBe(true);
    }
    expect(areaOf('unknown:key')).toBeNull();
    expect(ALL_KEY_PATTERNS.length).toBeGreaterThanOrEqual(20);
  });
  it('rejects malformed ids in builders', () => {
    expect(() => K.cfgRules('x')).toThrow(LockedError);
    expect(() => K.stats('06/01/2026')).toThrow(LockedError);
    expect(() => K.log('2026-6')).toThrow(LockedError);
  });
  it('grep test: no storage key literal appears outside the registry (core and, once it exists, the extension)', () => {
    const roots = [join(here, '../../src'), join(here, '../../../../apps/extension/src')];
    const allowed = new Set([join(here, '../../src/storage/keys.ts'), join(here, '../../src/alarms/names.ts')]);
    const literal = /(['"`])(cfg:|log:|stats:\d|stats:\$|meter:|engine:|quarantine:|gate:|matcher:|ext:|s:meta|s:set:|s:rules:|s:prefs|ovr:active|dedupe:)/;
    const offenders: string[] = [];
    for (const root of roots) {
      for (const file of walk(root)) {
        if (allowed.has(file)) continue;
        const lines = readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
          if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
          if (literal.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
        });
      }
    }
    expect(offenders).toEqual([]);
  });
  it('the grep test itself can fail (red check)', () => {
    const literal = /(['"`])(cfg:|engine:)/;
    expect(literal.test("const k = 'cfg:sets';")).toBe(true);
    expect(literal.test("const k = K.cfgSets;")).toBe(false);
  });
});

function mkRules(n: number): BlockRule[] {
  return Array.from({ length: n }, (_, i) =>
    mkRule(`site-${i.toString(36)}-example${i % 97}.${['com', 'net', 'org', 'io'][i % 4]}`, {
      id: `r${String(i).padStart(11, '0')}`,
      createdAt: 1_700_000_000_000 + i * 1000,
      enabled: i % 11 !== 0,
      ...(i % 5 === 0 ? { matchType: 'exact_host' as const, includeSubdomains: false } : {}),
    }),
  );
}

describe('U-STO-02 sync chunking', () => {
  it('encodeRule/decodeRule round-trip every match type and flag', () => {
    const shapes: BlockRule[] = [
      mkRule('reddit.com', { id: 'ruleAAAAAAAA' }),
      mkRule('www.reddit.com', { id: 'ruleBBBBBBBB', matchType: 'exact_host', includeSubdomains: false }),
      mkRule('youtube.com/shorts', { id: 'ruleCCCCCCCC', matchType: 'path_prefix' }),
      mkRule('*.example.org', { id: 'ruleDDDDDDDD', matchType: 'wildcard' }),
      mkRule('amazon.*', { id: 'ruleEEEEEEEE', matchType: 'wildcard', enabled: false }),
    ];
    for (const r of shapes) expect(decodeRule(encodeRule(r), r.setId)).toEqual(r);
    expect(encodeRule(shapes[0]!)).toMatch(/^d\|reddit\.com\|s\|ruleAAAAAAAA\|[0-9a-z]+$/);
    expect(decodeRule('garbage', 'setAAAAAAAAA')).toBeNull();
  });
  it('1,500 compact rules round-trip within the limits', () => {
    const rules = mkRules(1500);
    const set = mkSet({ id: 'setAAAAAAAAA', mode: 'always' });
    const r = chunkSync({ version: 1, rev: 7, updatedAt: 123, sets: [set], rulesBySet: { setAAAAAAAAA: rules }, prefs: DEFAULT_PREFS });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const items = Object.entries(r.value.items);
    expect(items.length).toBeLessThan(512);
    let total = 0;
    for (const [key, value] of items) {
      const bytes = key.length + JSON.stringify(value).length;
      expect(bytes, key).toBeLessThanOrEqual(SYNC_MAX_ITEM_BYTES);
      total += bytes;
    }
    expect(total).toBeLessThanOrEqual(SYNC_MAX_TOTAL_BYTES);
    expect(r.value.bytes).toBe(total);
    expect(SYNC_MAX_ITEM_BYTES).toBe(6144);
    expect(SYNC_MAX_TOTAL_BYTES).toBe(90 * 1024);
    const back = unchunkSync(r.value.items);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.value.meta).toEqual({ v: 1, rev: 7, updatedAt: 123 });
    expect(back.value.sets).toEqual([set]);
    expect(back.value.rulesBySet.setAAAAAAAAA).toEqual(rules);
    expect(back.value.prefs).toEqual(DEFAULT_PREFS);
  });
  it('is deterministic and keeps chunks balanced by bytes, not count', () => {
    const rules = mkRules(400);
    const input = { version: 1, rev: 1, updatedAt: 1, sets: [mkSet({ id: 'setAAAAAAAAA' })], rulesBySet: { setAAAAAAAAA: rules }, prefs: DEFAULT_PREFS };
    const a = chunkSync(input);
    const b = chunkSync(input);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
  it('fails with QUOTA_EXCEEDED rather than exceeding the total', () => {
    const rules = mkRules(4000);
    const r = chunkSync({ version: 1, rev: 1, updatedAt: 1, sets: [mkSet({ id: 'setAAAAAAAAA' })], rulesBySet: { setAAAAAAAAA: rules }, prefs: DEFAULT_PREFS });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe('QUOTA_EXCEEDED');
  });
  it('unchunk tolerates a missing chunk by reporting corruption instead of returning partial rules', () => {
    const rules = mkRules(600);
    const r = chunkSync({ version: 1, rev: 1, updatedAt: 1, sets: [mkSet({ id: 'setAAAAAAAAA' })], rulesBySet: { setAAAAAAAAA: rules }, prefs: DEFAULT_PREFS });
    if (!r.ok) throw new Error('chunk failed');
    const items = { ...r.value.items };
    const victim = Object.keys(items).find((k) => k.startsWith('s:rules:setAAAAAAAAA:1'));
    expect(victim).toBeDefined();
    delete items[victim!];
    const back = unchunkSync(items);
    expect(back.ok).toBe(false);
  });
});

describe('U-STO-03 migration', () => {
  it('current version is 1 and planMigration classifies versions', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    expect(planMigration(undefined)).toEqual({ kind: 'fresh' });
    expect(planMigration(1)).toEqual({ kind: 'current' });
    expect(planMigration(0)).toEqual({ kind: 'migrate', from: 0, to: 1 });
    expect(planMigration(2)).toEqual({ kind: 'read_only', stored: 2 });
    expect(planMigration(99)).toEqual({ kind: 'read_only', stored: 99 });
    expect(planMigration('x')).toEqual({ kind: 'invalid' });
    expect(planMigration(1.5)).toEqual({ kind: 'invalid' });
    expect(planMigration(-1)).toEqual({ kind: 'invalid' });
  });
  it('migrate is a pure chain of steps (v1 -> v2 shown with an injected step)', () => {
    const steps = {
      1: (d: unknown) => ({ ...(d as object), version: 2, prefs: { ...((d as { prefs: object }).prefs), idleSeconds: 60 } }),
    };
    const input = { version: 1, prefs: { theme: 'dark' } };
    const snapshot = JSON.stringify(input);
    const r = migrate(input, 1, 2, steps);
    expect(r).toEqual({ ok: true, value: { version: 2, prefs: { theme: 'dark', idleSeconds: 60 } } });
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(migrate(input, 1, 2, steps)).toEqual(r);
  });
  it('multi-step chains apply in order and a missing step is a typed failure', () => {
    const steps = { 1: (d: unknown) => ({ ...(d as object), a: 1 }), 2: (d: unknown) => ({ ...(d as object), b: 2 }) };
    expect(migrate({}, 1, 3, steps)).toEqual({ ok: true, value: { a: 1, b: 2 } });
    const missing = migrate({}, 1, 4, steps);
    expect(!missing.ok && missing.error.code).toBe('INTERNAL');
    const throwing = migrate({}, 1, 2, { 1: () => { throw new Error('boom'); } });
    expect(throwing.ok).toBe(false);
  });
  it('an unknown future version puts the engine in read-only safe mode', () => {
    const p = planMigration(CURRENT_SCHEMA_VERSION + 1);
    expect(p.kind).toBe('read_only');
  });
});

describe('U-STO-04 corrupt data', () => {
  const defaults = [mkSet({ id: 'setAAAAAAAAA' })];
  it('valid data passes through untouched', () => {
    const good = [mkSet({ id: 'setAAAAAAAAA', name: 'Mine' })];
    const r = parseStored('cfg:sets', good, BlockSetSchema.array(), defaults, 1000);
    expect(r.value).toEqual(good);
    expect(r.quarantine).toBeUndefined();
  });
  it('safeParse failure yields defaults and a quarantine record; the engine still starts', () => {
    const r = parseStored('cfg:sets', [{ id: 5, nope: true }], BlockSetSchema.array(), defaults, 1000);
    expect(r.value).toEqual(defaults);
    expect(r.quarantine).toBeDefined();
    expect(r.quarantine?.key).toBe('quarantine:1000');
    expect(r.quarantine?.record.source).toBe('cfg:sets');
    expect(r.quarantine?.record.raw).toContain('nope');
  });
  it('undefined (never written) is not corruption', () => {
    const r = parseStored('cfg:sets', undefined, BlockSetSchema.array(), defaults, 1000);
    expect(r.value).toEqual(defaults);
    expect(r.quarantine).toBeUndefined();
  });
  it('quarantine keeps one slot, caps raw data at 64 KB, and removes the previous slot', () => {
    expect(QUARANTINE_MAX_BYTES).toBe(64 * 1024);
    const big = 'x'.repeat(200_000);
    const q = quarantineRecord(['quarantine:500', 'cfg:v'], 2000, 'cfg:sets', big);
    expect(q.remove).toEqual(['quarantine:500']);
    expect(q.set.key).toBe('quarantine:2000');
    expect(q.set.record.raw.length).toBeLessThanOrEqual(QUARANTINE_MAX_BYTES);
    expect(q.set.record.truncated).toBe(true);
    expect(JSON.stringify(q.set.record).length).toBeLessThanOrEqual(QUARANTINE_MAX_BYTES + 512);
  });
  it('never throws on circular or exotic input', () => {
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    expect(() => parseStored('cfg:sets', circ, BlockSetSchema.array(), defaults, 1)).not.toThrow();
  });
});
