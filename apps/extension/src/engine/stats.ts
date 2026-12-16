import {
  DailyStatsSchema,
  emptyStats,
  K,
  parseStored,
  pruneStatsKeys,
  STATS_KEY_RE,
  type Credit,
  type DailyStats,
} from '@locked/core';
import type { Ctx } from './context.ts';

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

export async function readStats(ctx: Ctx, dateKeys: readonly string[]): Promise<Record<string, DailyStats>> {
  const keys = dateKeys.map((d) => K.stats(d));
  const raw = await ctx.ports.storage.get('local', keys);
  const now = ctx.ports.env.now();
  const out: Record<string, DailyStats> = {};
  for (const d of dateKeys) out[d] = parseStored(K.stats(d), raw[K.stats(d)], DailyStatsSchema, emptyStats(d), now).value;
  return out;
}

export async function writeStats(ctx: Ctx, stats: readonly DailyStats[]): Promise<void> {
  if (stats.length === 0) return;
  await ctx.ports.storage.set('local', Object.fromEntries(stats.map((s) => [K.stats(s.dateKey), s])));
}

/** Allowance seconds go to `setTimeSpentSec` (drives activation) and `domainTimeSpentSec` (insights). */
export async function applyCreditsToStats(ctx: Ctx, credits: readonly Credit[]): Promise<void> {
  const days = [...new Set(credits.map((c) => c.dateKey))];
  const current = await readStats(ctx, days);
  for (const c of credits) {
    const s = current[c.dateKey] as DailyStats;
    current[c.dateKey] = {
      ...s,
      setTimeSpentSec: { ...s.setTimeSpentSec, [c.setId]: round3((s.setTimeSpentSec[c.setId] ?? 0) + c.sec) },
      domainTimeSpentSec: { ...s.domainTimeSpentSec, [c.domain]: round3((s.domainTimeSpentSec[c.domain] ?? 0) + c.sec) },
    };
  }
  await writeStats(ctx, Object.values(current));
}

/** Deletes stats older than the retention window (400 days). Returns how many keys went. */
export async function pruneOldStats(ctx: Ctx, todayKey: string): Promise<number> {
  const all = await ctx.ports.storage.get('local', null);
  const keys = Object.keys(all).filter((k) => STATS_KEY_RE.test(k));
  const doomed = pruneStatsKeys(keys, todayKey);
  if (doomed.length > 0) await ctx.ports.storage.remove('local', doomed);
  return doomed.length;
}
