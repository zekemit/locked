import { z } from 'zod';
import {
  ActiveOverrideSchema,
  BlockRuleSchema,
  BlockSetSchema,
  CURRENT_SCHEMA_VERSION,
  DailyStatsSchema,
  DEFAULT_PREFS,
  DegradedSchema,
  emptyStats,
  K,
  MIGRATIONS,
  migrate,
  parseStored,
  planMigration,
  PrefsSchema,
  type ActiveOverride,
  type BlockRule,
  type BlockSet,
  type DailyStats,
  type Degraded,
  type Prefs,
  type Quarantine,
} from '@locked/core';
import type { Ctx } from './context.ts';

export interface LoadedState {
  readonly now: number;
  readonly today: string;
  readonly readOnly: boolean;
  readonly sets: BlockSet[];
  readonly rules: BlockRule[];
  readonly prefs: Prefs;
  readonly overrides: ActiveOverride[];
  readonly stats: DailyStats;
  /** Seconds metered today per allowance set. */
  readonly usage: Record<string, number>;
  readonly storedEpoch: number;
  readonly storedHash: string | null;
  readonly storedDegraded: Degraded | null;
  readonly quarantines: Quarantine[];
  /** Set when stored data is older than this build's schema: the migrated values, ready to be written back (once, by reconcile). */
  readonly migration: Migrated | null;
}

export interface Migrated {
  readonly from: number;
  readonly to: number;
  readonly sets: unknown;
  readonly prefs: unknown;
  readonly overrides: unknown;
  /** Raw rule lists by storage key. */
  readonly rules: Record<string, unknown>;
}

/** The schema version this build stamps on what it writes. */
export const schemaOf = (ctx: Ctx): { current: number; steps: Readonly<Record<number, (data: unknown) => unknown>> } => ctx.schema ?? { current: CURRENT_SCHEMA_VERSION, steps: MIGRATIONS };

const SetsSchema = z.array(BlockSetSchema).max(64);
const RulesSchema = z.array(BlockRuleSchema).max(5000);
const OverridesSchema = z.array(ActiveOverrideSchema).max(256);

/** Reads the authoritative state (storage.local). Corrupt values fall back to defaults and are quarantined, never fatal. */
export async function loadState(ctx: Ctx): Promise<LoadedState> {
  const { storage, env } = ctx.ports;
  const now = env.now();
  const today = env.clock().parts(now).dateKey;
  const head = await storage.get('local', [K.cfgVersion, K.cfgSets, K.cfgPrefs, K.ovrActive, K.stats(today), K.engine.epoch, K.engine.dnrHash, K.engine.degraded]);
  const quarantines: Quarantine[] = [];
  const take = <T>(source: string, raw: unknown, schema: z.ZodType<T>, fallback: T): T => {
    const r = parseStored(source, raw, schema, fallback, now);
    if (r.quarantine) quarantines.push(r.quarantine);
    return r.value;
  };

  const schema = schemaOf(ctx);
  const plan = planMigration(head[K.cfgVersion], schema.current);
  let rawSets = head[K.cfgSets];
  let rawPrefs = head[K.cfgPrefs];
  let rawOverrides = head[K.ovrActive];
  let rawRules: Record<string, unknown> | null = null;
  let migration: Migrated | null = null;
  let migrationFailed = false;
  if (plan.kind === 'migrate') {
    // Older data: run the pure migration steps over everything the config owns, in memory. Nothing is written here.
    const ids = Array.isArray(rawSets) ? rawSets.map((s) => (s as { id?: unknown } | null)?.id).filter((x): x is string => typeof x === 'string') : [];
    const keys: string[] = [];
    for (const id of ids) {
      try {
        keys.push(K.cfgRules(id));
      } catch {
        /* a malformed id has no rule list; the schema check below quarantines the set */
      }
    }
    const bundle = { sets: rawSets, prefs: rawPrefs, overrides: rawOverrides, rules: keys.length > 0 ? await storage.get('local', keys) : {} };
    const m = migrate(bundle, plan.from, plan.to, schema.steps);
    if (m.ok) {
      const b = m.value as typeof bundle;
      rawSets = b.sets;
      rawPrefs = b.prefs;
      rawOverrides = b.overrides;
      rawRules = b.rules;
      migration = { from: plan.from, to: plan.to, sets: b.sets, prefs: b.prefs, overrides: b.overrides, rules: b.rules };
    } else {
      migrationFailed = true; // never write half-migrated data: stay read-only and leave storage as it is
    }
  }
  const readOnly = plan.kind === 'read_only' || migrationFailed;
  const sets = take(K.cfgSets, rawSets, SetsSchema, [] as BlockSet[]);
  const prefs = take(K.cfgPrefs, rawPrefs, PrefsSchema, DEFAULT_PREFS);
  const overrides = take(K.ovrActive, rawOverrides, OverridesSchema, [] as ActiveOverride[]);
  const stats = take('stats', head[K.stats(today)], DailyStatsSchema, emptyStats(today));

  const rules: BlockRule[] = [];
  if (sets.length > 0) {
    const keys = sets.map((s) => K.cfgRules(s.id));
    const raw = rawRules ?? (await storage.get('local', keys));
    for (const s of sets) {
      const list = take(K.cfgRules(s.id), raw[K.cfgRules(s.id)], RulesSchema, [] as BlockRule[]);
      for (const r of list) if (r.setId === s.id) rules.push(r);
    }
  }

  const usage: Record<string, number> = {};
  for (const s of sets) if (s.mode === 'daily_allowance') usage[s.id] = stats.setTimeSpentSec[s.id] ?? 0;

  const epoch = head[K.engine.epoch];
  const hash = head[K.engine.dnrHash];
  const degraded = head[K.engine.degraded] === undefined ? null : take(K.engine.degraded, head[K.engine.degraded], DegradedSchema.nullable(), null);
  return {
    now,
    today,
    readOnly,
    sets,
    rules,
    prefs,
    overrides,
    stats,
    usage,
    storedEpoch: typeof epoch === 'number' ? epoch : 0,
    storedHash: typeof hash === 'string' ? hash : null,
    storedDegraded: degraded,
    quarantines,
    migration,
  };
}

export { CURRENT_SCHEMA_VERSION };
