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
}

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

  const plan = planMigration(head[K.cfgVersion]);
  const readOnly = plan.kind === 'read_only';
  const sets = take(K.cfgSets, head[K.cfgSets], SetsSchema, [] as BlockSet[]);
  const prefs = take(K.cfgPrefs, head[K.cfgPrefs], PrefsSchema, DEFAULT_PREFS);
  const overrides = take(K.ovrActive, head[K.ovrActive], OverridesSchema, [] as ActiveOverride[]);
  const stats = take('stats', head[K.stats(today)], DailyStatsSchema, emptyStats(today));

  const rules: BlockRule[] = [];
  if (sets.length > 0) {
    const keys = sets.map((s) => K.cfgRules(s.id));
    const raw = await storage.get('local', keys);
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
  };
}

export { CURRENT_SCHEMA_VERSION };
