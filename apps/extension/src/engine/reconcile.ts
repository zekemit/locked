import {
  ALLOW_BAND,
  clampPeriod,
  compileDnrRules,
  compileMatcher,
  DEFAULT_LITERAL_BUDGET,
  K,
  planAlarms,
  pruneOverrides,
  quarantineRecord,
  QUARANTINE_KEY_RE,
  REDIRECT_BAND,
  remainingSec,
  type AlarmSpec,
  type CompileInput,
  type CompileOutput,
  type Degraded,
  type DnrRule,
} from '@locked/core';
import type { Ctx, Snapshot } from './context.ts';
import { readMeterState } from './meterStore.ts';
import { loadState, schemaOf, type LoadedState } from './state.ts';

export interface ReconcileReport {
  readonly changed: boolean;
  readonly hash: string;
  readonly expiredOverrides: number;
  readonly redirectRules: number;
  readonly allowRules: number;
  readonly durationMs: number;
  readonly degraded: Degraded | null;
  readonly alarmsCreated: number;
  readonly alarmsCleared: number;
}

const inBands = (id: number): boolean => (id >= REDIRECT_BAND.min && id <= REDIRECT_BAND.max) || (id >= ALLOW_BAND.min && id <= ALLOW_BAND.max);

const hasRegex = (r: DnrRule): r is DnrRule & { condition: { regexFilter: string } } => typeof r.condition.regexFilter === 'string';

/** `isRegexSupported` on every regex rule, 40 at a time. Returns the rules Chrome refused. */
async function unsupportedRules(ctx: Ctx, rules: readonly DnrRule[]): Promise<DnrRule[]> {
  const bad: DnrRule[] = [];
  const candidates = rules.filter(hasRegex);
  for (let i = 0; i < candidates.length; i += 40) {
    const batch = candidates.slice(i, i + 40);
    const results = await Promise.all(batch.map((r) => ctx.ports.dnr.isRegexSupported(r.condition.regexFilter)));
    results.forEach((res, j) => {
      if (!res.isSupported) bad.push(batch[j] as DnrRule);
    });
  }
  return bad;
}

/** Compiles, asks Chrome whether each regex fits its memory limit, and repacks with a smaller literal budget when one does not (D14). */
async function compileSupported(ctx: Ctx, input: CompileInput): Promise<{ out: CompileOutput; unsupported: number }> {
  let budget = DEFAULT_LITERAL_BUDGET;
  for (;;) {
    const out = compileDnrRules(input, { literalBudget: budget });
    const bad = await unsupportedRules(ctx, out.rules);
    if (bad.length === 0) return { out, unsupported: 0 };
    if (budget <= 16) {
      const dropped = new Set(bad.map((r) => r.id));
      const kept = out.rules.filter((r) => !dropped.has(r.id));
      return { out: { ...out, rules: kept }, unsupported: bad.length };
    }
    budget = Math.max(16, Math.floor(budget * 0.6));
  }
}

async function applyAlarms(ctx: Ctx, specs: { create: readonly AlarmSpec[]; clear: readonly string[] }): Promise<void> {
  const { alarms } = ctx.ports;
  for (const name of specs.clear) await alarms.clear(name).catch(() => false);
  // One bad alarm must never abort a reconcile (I-ALM-03): the adapter reports failure instead of throwing.
  for (const spec of specs.create) await alarms.create({ ...spec, ...(spec.periodInMinutes !== undefined ? { periodInMinutes: clampPeriod(spec.periodInMinutes) } : {}) });
}

async function writeQuarantine(ctx: Ctx, st: LoadedState): Promise<void> {
  const last = st.quarantines[st.quarantines.length - 1];
  if (!last) return;
  const existing = Object.keys(await ctx.ports.storage.get('local', null)).filter((k) => QUARANTINE_KEY_RE.test(k));
  const q = quarantineRecord(existing, st.now, last.record.source, last.record.raw, last.record.issues);
  if (q.remove.length > 0) await ctx.ports.storage.remove('local', q.remove);
  await ctx.ports.storage.set('local', { [q.set.key]: q.set.record });
}

/**
 * Idempotent rebuild of everything derived from storage: expired overrides, DNR rules, alarms and the in-memory snapshot.
 * Caller holds the mutex. Safe to run on every wake (I-SW-01) and after every mutation.
 */
export async function reconcileLocked(ctx: Ctx, reason: string): Promise<ReconcileReport> {
  const { storage, dnr, alarms, env } = ctx.ports;
  const started = performance.now();
  let st = await loadState(ctx);
  if (st.migration && !st.readOnly) {
    await persistMigration(ctx, st);
    st = await loadState(ctx);
  }
  const { now } = st;
  const clock = env.clock();
  ctx.ports.idle.setDetectionInterval(st.prefs.idleSeconds);

  const { active: overrides, expired } = pruneOverrides(st.overrides, now);
  if (expired.length > 0 && !st.readOnly) await storage.set('local', { [K.ovrActive]: overrides });

  const input: CompileInput = { sets: st.sets, rules: st.rules, overrides, now, clock, usedTodaySec: st.usage, gateBase: env.gateBase };
  const first = compileDnrRules(input);

  // Fast path: nothing to apply when the installed rule ids are exactly the ones we would install and the hash matches.
  const installed = (await dnr.getDynamicRules()).map((r) => r.id).filter(inBands).sort((a, b) => a - b);
  const wantIds = first.rules.map((r) => r.id).sort((a, b) => a - b);
  const sameIds = installed.length === wantIds.length && installed.every((id, i) => id === wantIds[i]);
  const unchanged = st.storedHash === first.hash && sameIds;

  let out = first;
  let degraded: Degraded | null = null;
  let applied = unchanged;
  let dnrHash = st.storedHash;
  if (!unchanged) {
    const fitted = await compileSupported(ctx, input);
    out = fitted.out;
    try {
      await dnr.update({ removeRuleIds: installed, addRules: out.rules });
      applied = true;
      dnrHash = out.hash;
      if (fitted.unsupported > 0) degraded = { reason: 'regex_quota', at: now, detail: `${fitted.unsupported} rule(s) exceed Chrome's regex memory limit` };
    } catch (e) {
      degraded = { reason: 'dnr_update_failed', at: now, detail: String((e as Error)?.message ?? e).slice(0, 280) };
    }
  }
  if (!degraded && out.degrade) degraded = { reason: 'regex_quota', at: now, detail: `${out.degrade.droppedPatterns.length} pattern(s) are enforced by the navigation guard only` };
  if (!degraded && st.readOnly) degraded = { reason: 'read_only', at: now, detail: 'Stored data is from a newer version of Locked.' };
  if (!degraded && st.quarantines.length > 0) degraded = { reason: 'state_corrupt', at: now, detail: `${st.quarantines[0]?.record.source ?? 'data'} could not be read and was reset` };

  // Alarms are always re-derived from state (architecture.md section 6).
  const meter = await readMeterState(ctx);
  const metering = meter.startedAt !== null && meter.target
    ? meter.target.setIds.flatMap((id) => {
        const set = st.sets.find((s) => s.id === id);
        return set?.mode === 'daily_allowance' && set.dailyAllowanceSec !== undefined ? [{ setId: id, remainingSec: remainingSec(set.dailyAllowanceSec, st.usage[id] ?? 0) }] : [];
      })
    : [];
  const plan = planAlarms({ now, clock, sets: st.sets, overrides, metering, existing: await alarms.getAll() });
  await applyAlarms(ctx, plan);

  // In-memory snapshot for Layer 2 (navigation guard, sweep).
  const activeSetIds = new Set(out.activeSetIds);
  const allowanceIds = new Set(st.sets.filter((s) => s.enabled && s.mode === 'daily_allowance').map((s) => s.id));
  const epoch = st.storedEpoch > 0 ? st.storedEpoch : 1;
  const snapshot: Snapshot = {
    epoch,
    matcher: compileMatcher(st.rules, { activeSetIds }),
    meterMatcher: compileMatcher(st.rules, { activeSetIds: allowanceIds }),
    overrides,
    sets: st.sets,
    rules: st.rules,
    prefs: st.prefs,
    activeSetIds: out.activeSetIds,
    degraded,
    readOnly: st.readOnly,
  };

  const durationMs = Math.round(performance.now() - started);
  const writes: Record<string, unknown> = {
    [K.engine.epoch]: epoch,
    [K.engine.lastReconcile]: { at: now, reason: reason.slice(0, 40), durationMs, redirectRules: out.rules.filter((r) => r.action.type === 'redirect').length, allowRules: out.rules.filter((r) => r.action.type === 'allow').length, hash: out.hash, changed: !unchanged },
  };
  if (applied && dnrHash !== null) writes[K.engine.dnrHash] = dnrHash;
  await storage.set('local', writes);
  if (degraded) await storage.set('local', { [K.engine.degraded]: degraded });
  else if (st.storedDegraded) await storage.remove('local', [K.engine.degraded]);
  await writeQuarantine(ctx, st);

  ctx.mem.snapshot = snapshot;
  return {
    changed: !unchanged,
    hash: out.hash,
    expiredOverrides: expired.length,
    redirectRules: out.rules.filter((r) => r.action.type === 'redirect').length,
    allowRules: out.rules.filter((r) => r.action.type === 'allow').length,
    durationMs,
    degraded,
    alarmsCreated: plan.create.length,
    alarmsCleared: plan.clear.length,
  };
}

/**
 * `await ready()` starts every handler (architecture.md 5.4). Resolves at once when this worker already holds a snapshot that
 * matches `engine:epoch`; otherwise it runs one reconcile, shared by every handler that woke together.
 */
export function ready(ctx: Ctx): Promise<void> {
  if (ctx.mem.readying) return ctx.mem.readying;
  const run = async (): Promise<void> => {
    const snap = ctx.mem.snapshot;
    if (snap) {
      const stored = (await ctx.ports.storage.get('local', K.engine.epoch))[K.engine.epoch];
      if (stored === snap.epoch) return;
    }
    await ctx.mutex.run(() => reconcileLocked(ctx, 'wake'));
  };
  const p = run().finally(() => {
    if (ctx.mem.readying === p) ctx.mem.readying = null;
  });
  ctx.mem.readying = p;
  return p;
}

/** Writes migrated config back exactly once: the new values and the new version stamp together, so a crash between them cannot strand either. */
async function persistMigration(ctx: Ctx, st: LoadedState): Promise<void> {
  const m = st.migration;
  if (!m) return;
  const items: Record<string, unknown> = { ...m.rules, [K.cfgVersion]: schemaOf(ctx).current, [K.engine.epoch]: Math.max(st.storedEpoch, 0) + 1 };
  if (m.sets !== undefined) items[K.cfgSets] = m.sets;
  if (m.prefs !== undefined) items[K.cfgPrefs] = m.prefs;
  if (m.overrides !== undefined) items[K.ovrActive] = m.overrides;
  await ctx.ports.storage.set('local', items);
}
