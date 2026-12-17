import { z } from 'zod';
import { offerFor, type Offer } from './offer.ts';
import {
  allocateAllowId,
  BlockSetSchema,
  capOverrideLog,
  checkCooling,
  classifyEdit,
  contentHash,
  DailyStatsSchema,
  errResponse,
  evaluateUrl,
  friction,
  GateRecordSchema,
  getPreset,
  K,
  newGate,
  okResponse,
  OverrideLogSchema,
  parseCommand,
  parsePattern,
  parseStored,
  PrefsSchema,
  recordBlockAttempt,
  recordOverride,
  requestOverride,
  STORAGE_KEY_PREFIXES,
  urlInfo,
  emptyStats,
  type ActiveOverride,
  type BlockRule,
  type BlockSet,
  type Command,
  type OverrideLog,
  type Response,
} from '@locked/core';
import type { Ctx } from './context.ts';
import { newId } from './ids.ts';
import { reconcileLocked, ready } from './reconcile.ts';
import { sweep } from './sweep.ts';
import { mirrorToSync } from './syncMirror.ts';
import { loadState, schemaOf, type LoadedState } from './state.ts';
import { readStats, writeStats } from './stats.ts';

/** Who sent the command. Extension pages only; the adapter has already checked `sender.id` and the page URL. */
export interface Sender {
  readonly tabId: number | null;
  readonly incognito: boolean;
}

const MAX_RULES_PER_SET = 1500;
const MAX_SETS = 64;

const GateSchema = GateRecordSchema;
const LogsSchema = z.array(OverrideLogSchema);

// --- Persistence helpers --------------------------------------------------------------------------------------------------

interface ConfigChange {
  sets?: BlockSet[];
  rules?: Record<string, BlockRule[]>;
  removeRuleSets?: string[];
}

/** One `storage.set` for everything a command changes, plus the epoch bump, so a crash can never leave half a change. */
async function commitConfig(ctx: Ctx, st: LoadedState, change: ConfigChange): Promise<void> {
  const items: Record<string, unknown> = { [K.cfgVersion]: schemaOf(ctx).current, [K.engine.epoch]: Math.max(st.storedEpoch, 0) + 1 };
  if (change.sets) items[K.cfgSets] = change.sets;
  for (const [setId, list] of Object.entries(change.rules ?? {})) items[K.cfgRules(setId)] = list;
  await ctx.ports.storage.set('local', items);
  if (change.removeRuleSets?.length) await ctx.ports.storage.remove('local', change.removeRuleSets.map((id) => K.cfgRules(id)));
}

async function finish(ctx: Ctx, reason: string, data: unknown = {}): Promise<Response> {
  await reconcileLocked(ctx, reason);
  await sweep(ctx);
  await mirrorToSync(ctx);
  return okResponse(data);
}

const rulesOf = (st: LoadedState, setId: string): BlockRule[] => st.rules.filter((r) => r.setId === setId);

// --- Weakening edits go through the cooling-off gate (D11) -------------------------------------------------------------------

/**
 * A weakening edit returns FRICTION_REQUIRED with a gate key. The person waits out the cooling-off, repeats the same command,
 * and only then does it apply. The wait is measured from the persisted start, never from anything the client sends.
 */
async function frictionGate(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Command, affected: readonly BlockSet[]): Promise<Response | null> {
  const { storage } = ctx.ports;
  const f = friction(affected.length > 0 ? affected : st.sets);
  if (f.coolingOffSec === 0) return null;
  const key = contentHash(JSON.stringify(cmd));
  const storeKey = K.gate(sender.tabId ?? 0, key);
  const raw = (await storage.get('session', storeKey))[storeKey];
  const rec = parseStored('gate', raw, GateSchema.nullable(), null, st.now).value;
  const start = async (): Promise<Response> => {
    const g = newGate(st.now, f.coolingOffSec);
    await storage.set('session', { [storeKey]: { startedAt: g.startedAt, endsAt: g.endsAt, scope: `edit:${key}`, url: '', attemptNo: 1 } });
    return errResponse('FRICTION_REQUIRED', `This weakens a block, so Locked asks you to wait ${f.coolingOffSec} seconds first.`, { gateKey: key, coolingEndsAt: g.endsAt });
  };
  if (!rec) return start();
  const status = checkCooling(rec, st.now, f.coolingOffSec);
  if (status.status === 'restart') return start();
  if (status.status === 'cooling') return errResponse('FRICTION_REQUIRED', `Wait ${Math.ceil(status.remainingMs / 1000)} more seconds.`, { gateKey: key, coolingEndsAt: rec.startedAt + f.coolingOffSec * 1000 });
  await storage.remove('session', [storeKey]);
  return null;
}

const EDIT_TEXT: Record<string, string> = {
  rule_removed: 'Removed a site',
  rule_disabled: 'Turned off a site',
  rule_narrowed: 'Narrowed a site pattern',
  set_removed: 'Removed a block set',
  set_disabled: 'Turned off a block set',
  schedule_reduced: 'Shortened a schedule',
  mode_relaxed: 'Relaxed a block mode',
  session_shortened: 'Shortened a focus session',
  allowance_raised: 'Raised a daily limit',
  cooling_off_lowered: 'Lowered the cooling-off',
  reason_relaxed: 'Relaxed the reason requirement',
  override_duration_raised: 'Raised the override length',
};

/** A weakening edit that passed the cooling-off is written to the same journal as overrides, with `kind: 'edit'` (I-STO-03). */
async function journalEdit(ctx: Ctx, st: LoadedState, sender: Sender, reasons: ReadonlyArray<{ kind: string; setId?: string; ruleId?: string }>, coolingOffSec: number): Promise<void> {
  const { storage, env } = ctx.ports;
  const first = reasons[0];
  if (!first) return;
  const set = st.sets.find((x) => x.id === first.setId);
  const rule = st.rules.find((x) => x.id === first.ruleId);
  const what = [...new Set(reasons.map((r) => EDIT_TEXT[r.kind] ?? r.kind))].join('; ');
  const log: OverrideLog = OverrideLogSchema.parse({
    id: newId(env),
    timestamp: st.now,
    domain: rule?.pattern ?? set?.name ?? '',
    attemptedUrl: '',
    ruleId: first.ruleId ?? '',
    setId: first.setId ?? '',
    category: 'other',
    reason: set ? `${what} in "${set.name}"` : what,
    durationMin: 0,
    coolingOffCompletedSec: coolingOffSec,
    incognito: sender.incognito,
    kind: 'edit',
  });
  const month = env.clock().parts(st.now).dateKey.slice(0, 7);
  const raw = (await storage.get('local', K.log(month)))[K.log(month)];
  const logs = parseStored('log', raw, LogsSchema, [] as OverrideLog[], st.now).value;
  await storage.set('local', { [K.log(month)]: capOverrideLog([...logs, log]) });
}

async function applyEdit(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Command, after: { sets: BlockSet[]; rules: BlockRule[] }): Promise<Response | null> {
  const c = classifyEdit({ sets: st.sets, rules: st.rules }, after);
  if (!c.weakening) return null;
  const ids = new Set(c.reasons.flatMap((r) => (r.setId ? [r.setId] : [])));
  const affected = st.sets.filter((s) => ids.has(s.id));
  const gated = await frictionGate(ctx, st, sender, cmd, affected);
  if (gated) return gated;
  await journalEdit(ctx, st, sender, c.reasons, friction(affected.length > 0 ? affected : st.sets).coolingOffSec);
  return null;
}

// --- Command handlers -------------------------------------------------------------------------------------------------------

function validateSet(set: BlockSet): string | null {
  if (set.mode === 'daily_allowance' && set.dailyAllowanceSec === undefined) return 'A daily allowance needs a number of seconds.';
  if (set.mode === 'focus_session' && set.sessionEndsAt === undefined) return 'A focus session needs an end time.';
  if (set.mode === 'schedule' && set.schedules.length === 0) return 'A scheduled set needs at least one window.';
  return null;
}

async function upsertSet(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Extract<Command, { t: 'set.upsert' }>): Promise<Response> {
  const existing = cmd.set.id ? st.sets.find((s) => s.id === cmd.set.id) : undefined;
  if (!existing && st.sets.length >= MAX_SETS) return errResponse('QUOTA_EXCEEDED', `You can have up to ${MAX_SETS} block sets. Delete one before adding another.`);
  const full = BlockSetSchema.safeParse({ ...cmd.set, id: existing?.id ?? cmd.set.id ?? newId(ctx.ports.env), createdAt: existing?.createdAt ?? st.now, updatedAt: st.now });
  if (!full.success) return errResponse('INVALID_INPUT', 'That block set could not be saved. Check its name and settings, then try again.');
  const problem = validateSet(full.data);
  if (problem) return errResponse('INVALID_INPUT', problem);
  const sets = existing ? st.sets.map((s) => (s.id === existing.id ? full.data : s)) : [...st.sets, full.data];
  const gated = await applyEdit(ctx, st, sender, cmd, { sets, rules: st.rules });
  if (gated) return gated;
  await commitConfig(ctx, st, { sets });
  return finish(ctx, 'set.upsert', { id: full.data.id });
}

async function setEnabled(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Extract<Command, { t: 'set.setEnabled' }>): Promise<Response> {
  const target = st.sets.find((s) => s.id === cmd.setId);
  if (!target) return errResponse('INVALID_INPUT', 'That block set no longer exists. Reload the dashboard and choose another set.');
  const sets = st.sets.map((s) => (s.id === cmd.setId ? { ...s, enabled: cmd.enabled, updatedAt: st.now } : s));
  const gated = await applyEdit(ctx, st, sender, cmd, { sets, rules: st.rules });
  if (gated) return gated;
  await commitConfig(ctx, st, { sets });
  return finish(ctx, 'set.setEnabled');
}

async function addRule(ctx: Ctx, st: LoadedState, cmd: Extract<Command, { t: 'rule.add' }>): Promise<Response> {
  const set = st.sets.find((s) => s.id === cmd.setId);
  if (!set) return errResponse('INVALID_INPUT', 'That block set no longer exists. Reload the dashboard and choose another set.');
  const parsed = parsePattern(cmd.input, cmd.exactHost === undefined ? {} : { exactHost: cmd.exactHost });
  if (!parsed.ok) return errResponse(parsed.error.code, parsed.error.reason, parsed.error.suggestions ? { suggestions: parsed.error.suggestions } : {});
  const p = parsed.value;
  const list = rulesOf(st, set.id);
  const dup = list.find((r) => r.pattern === p.pattern && r.includeSubdomains === p.includeSubdomains);
  if (dup) return okResponse({ rule: dup, added: false });
  if (list.length >= MAX_RULES_PER_SET) return errResponse('QUOTA_EXCEEDED', `A block set can hold up to ${MAX_RULES_PER_SET} sites. Remove a site or start a new block set.`);
  const rule: BlockRule = { id: newId(ctx.ports.env), setId: set.id, pattern: p.pattern, matchType: p.matchType, includeSubdomains: p.includeSubdomains, enabled: true, createdAt: st.now };
  await commitConfig(ctx, st, { rules: { [set.id]: [...list, rule] } });
  return finish(ctx, 'rule.add', { rule, added: true });
}

async function removeRule(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Extract<Command, { t: 'rule.remove' }>): Promise<Response> {
  const rule = st.rules.find((r) => r.id === cmd.ruleId);
  if (!rule) return okResponse({ removed: false });
  const rules = st.rules.filter((r) => r.id !== rule.id);
  const gated = await applyEdit(ctx, st, sender, cmd, { sets: st.sets, rules });
  if (gated) return gated;
  await commitConfig(ctx, st, { rules: { [rule.setId]: rulesOf(st, rule.setId).filter((r) => r.id !== rule.id) } });
  return finish(ctx, 'rule.remove', { removed: true });
}

async function setPrefs(ctx: Ctx, st: LoadedState, cmd: Extract<Command, { t: 'prefs.set' }>): Promise<Response> {
  const merged = PrefsSchema.safeParse({ ...st.prefs, ...cmd.prefs });
  if (!merged.success) return errResponse('INVALID_INPUT', 'Those settings could not be saved. Check the values and try again.');
  await ctx.ports.storage.set('local', { [K.cfgVersion]: schemaOf(ctx).current, [K.cfgPrefs]: merged.data, [K.engine.epoch]: Math.max(st.storedEpoch, 0) + 1 });
  ctx.ports.idle.setDetectionInterval(merged.data.idleSeconds);
  return finish(ctx, 'prefs.set', { prefs: merged.data });
}

async function applyPreset(ctx: Ctx, st: LoadedState, cmd: Extract<Command, { t: 'preset.apply' }>): Promise<Response> {
  const preset = getPreset(cmd.presetId);
  if (!preset) return errResponse('INVALID_INPUT', 'That preset does not exist. Choose one of the listed presets.');
  if (st.sets.length >= MAX_SETS) return errResponse('QUOTA_EXCEEDED', `You can have up to ${MAX_SETS} block sets. Delete one before adding another.`);
  const set: BlockSet = {
    id: newId(ctx.ports.env),
    name: preset.name,
    mode: preset.mode,
    enabled: true,
    schedules: preset.mode === 'schedule' ? [{ days: [1, 2, 3, 4, 5], startMinute: 9 * 60, endMinute: 17 * 60 }] : [],
    coolingOffSec: preset.coolingOffSec,
    requireOverrideReason: true,
    minReasonLength: 12,
    maxOverrideDurationMin: preset.maxOverrideDurationMin,
    createdAt: st.now,
    updatedAt: st.now,
  };
  const rules: BlockRule[] = [];
  for (const pattern of preset.patterns) {
    const p = parsePattern(pattern);
    if (p.ok) rules.push({ id: newId(ctx.ports.env), setId: set.id, pattern: p.value.pattern, matchType: p.value.matchType, includeSubdomains: p.value.includeSubdomains, enabled: true, createdAt: st.now });
  }
  await commitConfig(ctx, st, { sets: [...st.sets, set], rules: { [set.id]: rules } });
  return finish(ctx, 'preset.apply', { id: set.id, rules: rules.length });
}

async function openGate(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Extract<Command, { t: 'gate.open' }>): Promise<Response> {
  const snap = ctx.mem.snapshot;
  if (!snap) return errResponse('INTERNAL', 'Locked is still starting. Wait a moment and try again.');
  if (sender.tabId === null) return errResponse('INVALID_INPUT', 'The block page must open in a tab. Open it in a normal browser tab and try again.');
  const d = evaluateUrl(snap.matcher, cmd.originalUrl);
  if (d.action !== 'block') return okResponse({ match: null });
  const overridden = evaluateUrl(snap.matcher, cmd.originalUrl, { overrides: snap.overrides, now: st.now });
  const sets = snap.sets.filter((s) => d.setIds.includes(s.id));
  const f = friction(sets);
  const key = contentHash(d.scope);
  const storeKey = K.gate(sender.tabId, key);
  const { storage } = ctx.ports;
  const raw = (await storage.get('session', storeKey))[storeKey];
  const prev = parseStored('gate', raw, GateSchema.nullable(), null, st.now).value;
  let rec = prev;
  let attemptNo = (prev?.attemptNo ?? 0) + 1;
  // A reload keeps its original start, so it can never shorten or restart the wait. A clock that moved backwards restarts it.
  if (!rec || checkCooling(rec, st.now, f.coolingOffSec).status === 'restart') {
    const g = newGate(st.now, f.coolingOffSec);
    rec = { startedAt: g.startedAt, endsAt: g.endsAt, scope: d.scope, url: cmd.originalUrl, attemptNo };
    if (!prev) attemptNo = 1;
  }
  rec = { ...rec, url: cmd.originalUrl, attemptNo, endsAt: rec.startedAt + f.coolingOffSec * 1000 };
  await storage.set('session', { [storeKey]: rec });

  // Count the attempt once per tab and scope per minute; the stats record the domain, never the URL.
  const info = urlInfo(cmd.originalUrl);
  const clock = ctx.ports.env.clock();
  const parts = clock.parts(st.now);
  const dedupeRaw = (await storage.get('session', K.dedupe))[K.dedupe];
  const dedupe = parseStored(K.dedupe, dedupeRaw, z.record(z.string(), z.number()), {}, st.now).value;
  const day = (await readStats(ctx, [parts.dateKey]))[parts.dateKey] ?? emptyStats(parts.dateKey);
  const counted = recordBlockAttempt(day, { hour: Math.floor(parts.minuteOfDay / 60), domain: info?.host ?? 'unknown', tabId: sender.tabId, scope: d.scope, now: st.now }, dedupe, snap.prefs.distractionCostSec);
  if (counted.counted) await writeStats(ctx, [counted.stats]);
  await storage.set('session', { [K.dedupe]: counted.dedupe });

  return okResponse({
    match: { scope: d.scope, pattern: d.primary.pattern, matchType: d.primary.matchType, domain: info?.host ?? '', setIds: d.setIds },
    gateKey: key,
    attemptNo,
    now: st.now,
    coolingOffSec: f.coolingOffSec,
    coolingEndsAt: rec.endsAt,
    requireReason: f.requireReason,
    minReasonLength: f.minReasonLength,
    maxDurationMin: f.maxDurationMin,
    alreadyAllowed: overridden.action === 'allow',
  });
}

async function requestOverrideCommand(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Extract<Command, { t: 'override.request' }>): Promise<Response> {
  const snap = ctx.mem.snapshot;
  if (!snap) return errResponse('INTERNAL', 'Locked is still starting. Wait a moment and try again.');
  if (sender.tabId === null) return errResponse('INVALID_INPUT', 'The block page must open in a tab. Open it in a normal browser tab and try again.');
  const { storage, env } = ctx.ports;
  const storeKey = K.gate(sender.tabId, cmd.gateKey);
  const raw = (await storage.get('session', storeKey))[storeKey];
  const rec = parseStored('gate', raw, GateSchema.nullable(), null, st.now).value;
  if (!rec) return errResponse('COOLING_OFF_ACTIVE', 'Wait for the countdown on the block page, then try again.');
  const d = evaluateUrl(snap.matcher, rec.url);
  if (d.action !== 'block') return okResponse({ kind: 'not_blocked', navigateTo: rec.url });
  const sets = snap.sets.filter((s) => d.setIds.includes(s.id));
  const used = st.overrides.map((o) => o.dnrAllowRuleId);
  const allowRuleId = allocateAllowId(used);
  if (allowRuleId === null) return errResponse('QUOTA_EXCEEDED', 'Too many overrides are active at once. End one from the popup, or wait for one to run out.');
  const info = urlInfo(rec.url);
  const out = requestOverride({
    now: st.now,
    gate: { startedAt: rec.startedAt, endsAt: rec.endsAt },
    sets,
    scope: d.scope,
    domain: info?.host ?? '',
    ruleId: d.primary.ruleId,
    setId: d.primary.setId,
    // An incognito attempt keeps no URL anywhere (I-INC-02).
    url: sender.incognito ? '' : rec.url,
    category: cmd.category,
    reason: cmd.reason,
    durationMin: cmd.durationMin,
    existing: st.overrides,
    ids: { overrideId: newId(env), logId: newId(env), allowRuleId },
    incognito: sender.incognito,
  });
  if (!out.ok) return errResponse(out.error.code, out.error.reason);
  if (out.value.kind === 'existing') return okResponse({ kind: 'existing', expiresAt: out.value.override.expiresAt, scope: out.value.override.scope, navigateTo: rec.url });

  const { override, log } = out.value;
  const month = ctx.ports.env.clock().parts(st.now).dateKey.slice(0, 7);
  const logRaw = (await storage.get('local', K.log(month)))[K.log(month)];
  const logs = parseStored('log', logRaw, LogsSchema, [] as OverrideLog[], st.now).value;
  const parts = ctx.ports.env.clock().parts(st.now);
  const day = (await readStats(ctx, [parts.dateKey]))[parts.dateKey] ?? emptyStats(parts.dateKey);
  const stats = recordOverride(day, { minutes: log.durationMin, category: log.category }, snap.prefs.distractionCostSec);
  await storage.set('local', {
    [K.ovrActive]: [...st.overrides, override],
    [K.log(month)]: capOverrideLog([...logs, log]),
    [K.stats(parts.dateKey)]: DailyStatsSchema.parse(stats),
    [K.engine.epoch]: Math.max(st.storedEpoch, 0) + 1,
  });
  await reconcileLocked(ctx, 'override.request');
  return okResponse({ kind: 'granted', expiresAt: override.expiresAt, scope: override.scope, navigateTo: rec.url });
}

async function revokeOverride(ctx: Ctx, st: LoadedState, cmd: Extract<Command, { t: 'override.revoke' }>): Promise<Response> {
  const next = st.overrides.filter((o: ActiveOverride) => o.id !== cmd.id);
  if (next.length === st.overrides.length) return okResponse({ revoked: false });
  await ctx.ports.storage.set('local', { [K.ovrActive]: next, [K.engine.epoch]: Math.max(st.storedEpoch, 0) + 1 });
  return finish(ctx, 'override.revoke', { revoked: true });
}

function offerOf(tabUrl: string | undefined): { offer?: Offer } {
  const offer = tabUrl === undefined ? undefined : offerFor(tabUrl);
  return offer ? { offer } : {};
}

/** The daily-allowance set that is metering this tab, with the time it has left today (the popup's "Xm left" pill). */
function allowanceFor(st: LoadedState, snap: Ctx['mem']['snapshot'], tabUrl: string | undefined): { allowance?: { setId: string; name: string; remainingSec: number } } {
  if (!snap || tabUrl === undefined) return {};
  const d = evaluateUrl(snap.meterMatcher, tabUrl);
  if (d.action !== 'block') return {};
  let best: { setId: string; name: string; remainingSec: number } | undefined;
  for (const id of d.setIds) {
    const set = st.sets.find((s) => s.id === id);
    if (!set || set.mode !== 'daily_allowance' || set.dailyAllowanceSec === undefined) continue;
    const remainingSec = Math.max(0, set.dailyAllowanceSec - (st.usage[id] ?? 0));
    if (!best || remainingSec < best.remainingSec) best = { setId: id, name: set.name, remainingSec };
  }
  return best ? { allowance: best } : {};
}

async function snapshotCommand(ctx: Ctx, st: LoadedState, cmd: Extract<Command, { t: 'state.snapshot' }>): Promise<Response> {
  const snap = ctx.mem.snapshot;
  const tab = cmd.tabUrl === undefined ? null : evaluateUrl(snap?.matcher ?? { byHost: new Map(), tld: [], skipped: [] }, cmd.tabUrl, { overrides: snap?.overrides ?? [], now: st.now });
  return okResponse({
    now: st.now,
    readOnly: st.readOnly,
    degraded: snap?.degraded ?? null,
    sets: st.sets.map((s) => ({
      id: s.id,
      name: s.name,
      mode: s.mode,
      enabled: s.enabled,
      active: snap?.activeSetIds.includes(s.id) ?? false,
      rules: rulesOf(st, s.id).length,
      schedules: s.schedules,
      ...(s.dailyAllowanceSec === undefined ? {} : { dailyAllowanceSec: s.dailyAllowanceSec }),
      ...(s.sessionEndsAt === undefined ? {} : { sessionEndsAt: s.sessionEndsAt }),
      coolingOffSec: s.coolingOffSec,
      requireOverrideReason: s.requireOverrideReason,
      minReasonLength: s.minReasonLength,
      maxOverrideDurationMin: s.maxOverrideDurationMin,
      usedTodaySec: st.usage[s.id] ?? 0,
    })),
    prefs: st.prefs,
    overrides: st.overrides.filter((o) => st.now < o.expiresAt),
    today: { blockedAttempts: st.stats.blockedAttempts, overrideCount: st.stats.overrideCount, estimatedSecondsSaved: st.stats.estimatedSecondsSaved },
    tab: tab === null ? null : tab.action === 'block' ? { blocked: true, scope: tab.scope } : { blocked: false, reason: tab.reason, ...allowanceFor(st, snap, cmd.tabUrl), ...offerOf(cmd.tabUrl) },
  });
}

async function statsRange(ctx: Ctx, cmd: Extract<Command, { t: 'stats.range' }>): Promise<Response> {
  const keys = (await ctx.ports.storage.get('local', null));
  const days = Object.keys(keys)
    .map((k) => /^stats:(\d{4}-\d{2}-\d{2})$/.exec(k)?.[1])
    .filter((d): d is string => d !== undefined && d >= cmd.from && d <= cmd.to)
    .sort();
  if (days.length > 400) return errResponse('INVALID_INPUT', 'Ask for at most 400 days at a time.');
  const stats = await readStats(ctx, days);
  return okResponse({ days: days.map((d) => DailyStatsSchema.parse(stats[d])) });
}

async function exportData(ctx: Ctx): Promise<Response> {
  const all = await ctx.ports.storage.get('local', null);
  const keep = Object.entries(all).filter(([k]) => /^(cfg|ovr|log|stats):/.test(k));
  return okResponse({ format: 'locked-export', version: 1, exportedAt: ctx.ports.env.now(), data: Object.fromEntries(keep) });
}

async function wipeData(ctx: Ctx, st: LoadedState, sender: Sender, cmd: Extract<Command, { t: 'data.wipe' }>): Promise<Response> {
  const enabled = st.sets.filter((s) => s.enabled);
  if (enabled.length > 0) {
    const gated = await frictionGate(ctx, st, sender, cmd, enabled);
    if (gated) return gated;
  }
  const { storage } = ctx.ports;
  const local = Object.keys(await storage.get('local', null)).filter((k) => STORAGE_KEY_PREFIXES.some((p) => k.startsWith(p)));
  await storage.remove('local', local);
  await storage.remove('session', Object.keys(await storage.get('session', null)));
  return finish(ctx, 'data.wipe', { wiped: local.length });
}

// --- Entry point ------------------------------------------------------------------------------------------------------------

const READ_ONLY_OK = new Set<Command['t']>(['state.snapshot', 'stats.range', 'data.export', 'gate.open']);

/** Every command is validated, then runs alone under the mutex (I-SW-06): 20 concurrent commands behave like 20 sequential ones. */
export async function handleCommand(ctx: Ctx, raw: unknown, sender: Sender): Promise<Response> {
  const parsed = parseCommand(raw);
  if (!parsed.ok) return errResponse('INVALID_INPUT', parsed.error.reason);
  const cmd = parsed.value;
  await ready(ctx);
  return ctx.mutex.run(async () => {
    try {
      const st = await loadState(ctx);
      if (st.readOnly && !READ_ONLY_OK.has(cmd.t)) return errResponse('ENGINE_DEGRADED', 'These settings were saved by a newer version of Locked, so this version will not change them. Update Locked to edit them.');
      switch (cmd.t) {
        case 'rule.add':
          return await addRule(ctx, st, cmd);
        case 'rule.remove':
          return await removeRule(ctx, st, sender, cmd);
        case 'set.upsert':
          return await upsertSet(ctx, st, sender, cmd);
        case 'set.setEnabled':
          return await setEnabled(ctx, st, sender, cmd);
        case 'prefs.set':
          return await setPrefs(ctx, st, cmd);
        case 'gate.open':
          return await openGate(ctx, st, sender, cmd);
        case 'override.request':
          return await requestOverrideCommand(ctx, st, sender, cmd);
        case 'override.revoke':
          return await revokeOverride(ctx, st, cmd);
        case 'state.snapshot':
          return await snapshotCommand(ctx, st, cmd);
        case 'stats.range':
          return await statsRange(ctx, cmd);
        case 'data.export':
          return await exportData(ctx);
        case 'data.wipe':
          return await wipeData(ctx, st, sender, cmd);
        case 'preset.apply':
          return await applyPreset(ctx, st, cmd);
      }
    } catch (e) {
      console.error('[locked] command failed', cmd.t, e);
      return errResponse('INTERNAL', 'Something went wrong and nothing was changed. Try again, and reload the extension if it keeps happening.');
    }
  });
}
