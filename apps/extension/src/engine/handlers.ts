import {
  capOverrideLog,
  DailyStatsSchema,
  GATE_KEY_RE,
  K,
  OverrideLogSchema,
  parseAlarmName,
  parseStored,
  GateRecordSchema,
  estimatedSecondsSaved,
  emptyStats,
  addDays,
  type OverrideLog,
} from '@locked/core';
import { z } from 'zod';
import type { Ctx } from './context.ts';
import { meterStepLocked } from './meter.ts';
import { reconcileLocked, ready } from './reconcile.ts';
import { loadState } from './state.ts';
import { pruneOldStats, readStats, writeStats } from './stats.ts';
import { sweep } from './sweep.ts';
import { mirrorToSync } from './syncMirror.ts';

const GATE_STALE_MS = 30 * 60_000;
const LogsSchema = z.array(OverrideLogSchema);

/** Removes gate records older than 30 minutes and, with `tabId`, every record of a closed tab. */
export async function pruneGates(ctx: Ctx, tabId?: number): Promise<number> {
  const { storage, env } = ctx.ports;
  const now = env.now();
  const all = await storage.get('session', null);
  const doomed: string[] = [];
  for (const [key, value] of Object.entries(all)) {
    const m = GATE_KEY_RE.exec(key);
    if (!m) continue;
    const rec = parseStored('gate', value, GateRecordSchema.nullable(), null, now).value;
    if ((tabId !== undefined && Number(m[1]) === tabId) || !rec || now - rec.startedAt > GATE_STALE_MS) doomed.push(key);
  }
  if (doomed.length > 0) await storage.remove('session', doomed);
  return doomed.length;
}

/** Local midnight: the previous day is finalised once, retention is enforced and the override journal stays under its cap. */
async function dailyRollup(ctx: Ctx): Promise<void> {
  const st = await loadState(ctx);
  const yesterday = addDays(st.today, -1);
  const [y] = Object.values(await readStats(ctx, [yesterday]));
  if (y) await writeStats(ctx, [DailyStatsSchema.parse({ ...y, estimatedSecondsSaved: estimatedSecondsSaved(y.blockedAttempts, y.overrideCount, st.prefs.distractionCostSec) })]);
  await pruneOldStats(ctx, st.today);

  const all = await ctx.ports.storage.get('local', null);
  const months = Object.keys(all).filter((k) => /^log:\d{4}-\d{2}$/.test(k)).sort();
  const merged: OverrideLog[] = months.flatMap((k) => parseStored(k, all[k], LogsSchema, [] as OverrideLog[], st.now).value);
  if (merged.length > 5000) {
    const keep = new Set(capOverrideLog(merged).map((l) => l.id));
    for (const k of months) {
      const list = parseStored(k, all[k], LogsSchema, [] as OverrideLog[], st.now).value.filter((l) => keep.has(l.id));
      await ctx.ports.storage.set('local', { [k]: list });
    }
  }
  if (!(await ctx.ports.storage.get('local', K.stats(st.today)))[K.stats(st.today)]) await writeStats(ctx, [emptyStats(st.today)]);
}

/** One alarm fired. Every kind ends in the same two steps: re-derive from state (reconcile), then enforce on open tabs (sweep). */
export async function onAlarm(ctx: Ctx, name: string): Promise<void> {
  const parsed = parseAlarmName(name);
  if (!parsed) return;
  await ready(ctx);
  await ctx.mutex.run(async () => {
    switch (parsed.kind) {
      case 'sched:tick':
        await pruneGates(ctx);
        await meterStepLocked(ctx, { kind: 'tick' });
        await mirrorToSync(ctx);
        return;
      case 'alw':
        await meterStepLocked(ctx, { kind: 'tick' });
        return;
      case 'stats:rollup':
        await meterStepLocked(ctx, { kind: 'tick' });
        await dailyRollup(ctx);
        await reconcileLocked(ctx, 'rollup');
        await sweep(ctx);
        return;
      default:
        await reconcileLocked(ctx, parsed.kind);
        await sweep(ctx);
    }
  });
}

export async function onIdleState(ctx: Ctx, state: 'active' | 'idle' | 'locked'): Promise<void> {
  await ready(ctx);
  await ctx.mutex.run(() => meterStepLocked(ctx, { kind: 'idle', state }).then(() => undefined));
}

/** Tab switched, window focus moved, URL changed or audio started/stopped: the metered target may have changed. */
export async function onTabActivity(ctx: Ctx): Promise<void> {
  await ready(ctx);
  await ctx.mutex.run(() => meterStepLocked(ctx, { kind: 'target' }).then(() => undefined));
}

export async function onTabClosed(ctx: Ctx, tabId: number): Promise<void> {
  await ctx.mutex.run(() => pruneGates(ctx, tabId).then(() => undefined));
  await onTabActivity(ctx);
}

/** Install, update and browser start all do the same thing: rebuild from storage. */
export async function onStartup(ctx: Ctx, reason: string): Promise<void> {
  await ctx.mutex.run(async () => {
    await reconcileLocked(ctx, reason);
    await sweep(ctx);
    await mirrorToSync(ctx);
  });
}
