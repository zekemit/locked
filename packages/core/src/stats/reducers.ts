import { addDays, weekdayOfDateKey, parseDateKey } from '../schedule/localClock.ts';
import { STATS_KEY_RE } from '../storage/keys.ts';
import type { DailyStats, OverrideCategory, OverrideLog, Prefs } from '../types.ts';

export const DEDUPE_WINDOW_MS = 60_000;
export const STATS_RETENTION_DAYS = 400;
export const OVERRIDE_LOG_CAP = 5_000;

export function emptyStats(dateKey: string): DailyStats {
  return {
    dateKey,
    blockedAttempts: 0,
    estimatedSecondsSaved: 0,
    overrideCount: 0,
    overrideMinutesGranted: 0,
    hourlyBlocks: new Array<number>(24).fill(0),
    domainBlocks: {},
    domainTimeSpentSec: {},
    setTimeSpentSec: {},
    overrideCategoryCounts: {},
  };
}

/** (attempts - overrides) * cost, clamped at 0. Always presented as an estimate. */
export const estimatedSecondsSaved = (attempts: number, overrides: number, costSec: number): number => Math.max(0, attempts - overrides) * Math.max(0, costSec);

/** `${tabId}|${scope}` -> epoch ms of the last counted attempt. Lives in storage.session. */
export type DedupeMap = Readonly<Record<string, number>>;

export interface BlockAttemptEvent {
  readonly hour: number;
  readonly domain: string;
  readonly tabId: number;
  readonly scope: string;
  readonly now: number;
}

export function recordBlockAttempt(stats: DailyStats, ev: BlockAttemptEvent, dedupe: DedupeMap, costSec: number): { stats: DailyStats; dedupe: DedupeMap; counted: boolean } {
  const fresh: Record<string, number> = {};
  for (const [k, t] of Object.entries(dedupe)) if (ev.now - t < DEDUPE_WINDOW_MS) fresh[k] = t;
  const key = `${ev.tabId}|${ev.scope}`;
  if (fresh[key] !== undefined) return { stats, dedupe: fresh, counted: false };
  fresh[key] = ev.now;
  const hourly = [...stats.hourlyBlocks];
  hourly[ev.hour] = (hourly[ev.hour] ?? 0) + 1;
  const attempts = stats.blockedAttempts + 1;
  return {
    stats: {
      ...stats,
      blockedAttempts: attempts,
      hourlyBlocks: hourly,
      domainBlocks: { ...stats.domainBlocks, [ev.domain]: (stats.domainBlocks[ev.domain] ?? 0) + 1 },
      estimatedSecondsSaved: estimatedSecondsSaved(attempts, stats.overrideCount, costSec),
    },
    dedupe: fresh,
    counted: true,
  };
}

export function recordOverride(stats: DailyStats, ev: { minutes: number; category: OverrideCategory }, costSec: number): DailyStats {
  const overrides = stats.overrideCount + 1;
  return {
    ...stats,
    overrideCount: overrides,
    overrideMinutesGranted: stats.overrideMinutesGranted + ev.minutes,
    overrideCategoryCounts: { ...stats.overrideCategoryCounts, [ev.category]: (stats.overrideCategoryCounts[ev.category] ?? 0) + 1 },
    estimatedSecondsSaved: estimatedSecondsSaved(stats.blockedAttempts, overrides, costSec),
  };
}

// --- Rollups ---------------------------------------------------------------------------------------

export interface Rollup {
  readonly days: readonly DailyStats[];
  readonly totals: { readonly blockedAttempts: number; readonly estimatedSecondsSaved: number; readonly overrideCount: number; readonly overrideMinutesGranted: number };
  readonly overrideCategoryCounts: Readonly<Partial<Record<OverrideCategory, number>>>;
  readonly topDomains: ReadonlyArray<{ readonly domain: string; readonly blocks: number }>;
}

export function rollup(byDate: Readonly<Record<string, DailyStats>>, endDateKey: string, days: number): Rollup {
  const list: DailyStats[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const key = addDays(endDateKey, -i);
    list.push(byDate[key] ?? emptyStats(key));
  }
  const totals = { blockedAttempts: 0, estimatedSecondsSaved: 0, overrideCount: 0, overrideMinutesGranted: 0 };
  const categories: Partial<Record<OverrideCategory, number>> = {};
  const domains = new Map<string, number>();
  for (const d of list) {
    totals.blockedAttempts += d.blockedAttempts;
    totals.estimatedSecondsSaved += d.estimatedSecondsSaved;
    totals.overrideCount += d.overrideCount;
    totals.overrideMinutesGranted += d.overrideMinutesGranted;
    for (const [c, n] of Object.entries(d.overrideCategoryCounts) as Array<[OverrideCategory, number]>) categories[c] = (categories[c] ?? 0) + n;
    for (const [dom, n] of Object.entries(d.domainBlocks)) domains.set(dom, (domains.get(dom) ?? 0) + n);
  }
  const topDomains = [...domains.entries()]
    .map(([domain, blocks]) => ({ domain, blocks }))
    .sort((a, b) => b.blocks - a.blocks || (a.domain < b.domain ? -1 : 1))
    .slice(0, 10);
  return { days: list, totals, overrideCategoryCounts: categories, topDomains };
}

/** 7 rows (Sunday first) by 24 hours of blocked attempts, using each day's own local weekday. */
export function heatmap(days: readonly DailyStats[]): number[][] {
  const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const d of days) {
    const row = grid[weekdayOfDateKey(d.dateKey)] as number[];
    d.hourlyBlocks.forEach((n, h) => {
      row[h] = (row[h] ?? 0) + n;
    });
  }
  return grid;
}

// --- Streak ----------------------------------------------------------------------------------------

const enforced = (d: DailyStats | undefined): boolean => d !== undefined && (d.blockedAttempts > 0 || d.hourlyBlocks.some((n) => n > 0));

/**
 * Consecutive calendar days with enforcement and no overrides, ending today or yesterday.
 * Today only counts once it has an attempt; an override today ends the streak at zero.
 */
export function streak(byDate: Readonly<Record<string, DailyStats>>, todayKey: string): number {
  const today = byDate[todayKey];
  if (today !== undefined && today.overrideCount > 0) return 0;
  let n = enforced(today) ? 1 : 0;
  for (let i = 1; ; i++) {
    const d = byDate[addDays(todayKey, -i)];
    if (!enforced(d) || (d as DailyStats).overrideCount > 0) return n;
    n += 1;
  }
}

// --- Retention -------------------------------------------------------------------------------------

/** Storage keys of daily stats older than the retention window. */
export function pruneStatsKeys(keys: readonly string[], todayKey: string, retentionDays = STATS_RETENTION_DAYS): string[] {
  const oldest = addDays(todayKey, -retentionDays);
  const [oy, om, od] = parseDateKey(oldest);
  const cutoff = Date.UTC(oy, om - 1, od);
  const out: string[] = [];
  for (const key of keys) {
    const m = STATS_KEY_RE.exec(key);
    if (!m) continue;
    const [y, mo, d] = parseDateKey(m[1] as string);
    if (Date.UTC(y, mo - 1, d) < cutoff) out.push(key);
  }
  return out.sort();
}

/** Oldest first, newest 5,000 kept. */
export function capOverrideLog(logs: readonly OverrideLog[], cap = OVERRIDE_LOG_CAP): OverrideLog[] {
  const sorted = [...logs].sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : 1));
  return sorted.length > cap ? sorted.slice(sorted.length - cap) : sorted;
}

// --- External projection ---------------------------------------------------------------------------

export interface ExternalSummary {
  readonly protocol: 1;
  readonly totals: Rollup['totals'];
  /** 24 buckets summed over the range. */
  readonly hourlyBlocks: readonly number[];
  /** 7 x 24, Sunday first. */
  readonly weekdayHour: readonly (readonly number[])[];
  readonly overrideCategoryCounts: Readonly<Partial<Record<OverrideCategory, number>>>;
  readonly topDomains?: ReadonlyArray<{ readonly domain: string; readonly blocks: number }>;
}

/** What the hub may see. No URL or domain string leaves the extension unless the user turned `shareTopDomains` on. */
export function externalSummary(r: Rollup, prefs: Pick<Prefs, 'shareTopDomains'>): ExternalSummary {
  const hourly = new Array<number>(24).fill(0);
  for (const d of r.days) d.hourlyBlocks.forEach((n, h) => (hourly[h] = (hourly[h] ?? 0) + n));
  const base: ExternalSummary = { protocol: 1, totals: r.totals, hourlyBlocks: hourly, weekdayHour: heatmap(r.days), overrideCategoryCounts: r.overrideCategoryCounts };
  return prefs.shareTopDomains ? { ...base, topDomains: r.topDomains } : base;
}
