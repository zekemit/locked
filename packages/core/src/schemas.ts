import { z } from 'zod';

/** Zod source of truth for persisted domain objects. `types.ts` re-exports the inferred types. */

export const RuleMatchTypeSchema = z.enum(['domain', 'exact_host', 'path_prefix', 'wildcard']);
export const ScheduleDaySchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]);

export const TimeWindowSchema = z.object({
  days: z.array(ScheduleDaySchema).max(7),
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(0).max(1440),
});

export const BlockRuleSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  setId: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  pattern: z.string().min(1).max(253 + 128),
  matchType: RuleMatchTypeSchema,
  includeSubdomains: z.boolean(),
  enabled: z.boolean(),
  createdAt: z.number().int().nonnegative(),
});

export const BlockSetSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  name: z.string().min(1).max(64),
  mode: z.enum(['always', 'schedule', 'daily_allowance', 'focus_session']),
  enabled: z.boolean(),
  schedules: z.array(TimeWindowSchema).max(32),
  dailyAllowanceSec: z.number().int().positive().max(86400).optional(),
  sessionEndsAt: z.number().int().nonnegative().optional(),
  coolingOffSec: z.number().int().min(0).max(600),
  requireOverrideReason: z.boolean(),
  minReasonLength: z.number().int().min(0).max(280),
  maxOverrideDurationMin: z.number().int().min(5).max(30),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const OVERRIDE_CATEGORIES = ['urgent_work', 'quick_lookup', 'communication', 'intentional_break', 'misclassified', 'other'] as const;
export const OverrideCategorySchema = z.enum(OVERRIDE_CATEGORIES);

export const ActiveOverrideSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  /** Matched host at grant time (display only). */
  domain: z.string(),
  /** Canonical pattern of the most specific matching rule (D3). The allow rule is scoped to it. */
  scope: z.string(),
  ruleId: z.string(),
  setId: z.string(),
  grantedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  dnrAllowRuleId: z.number().int().min(20000).max(20499),
});

export const OverrideLogSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  timestamp: z.number().int().nonnegative(),
  domain: z.string(),
  attemptedUrl: z.string(),
  ruleId: z.string(),
  setId: z.string(),
  category: OverrideCategorySchema,
  reason: z.string(),
  /** Zero for a journaled settings edit. */
  durationMin: z.number().int().nonnegative(),
  /** Absent means an override. `edit` is a weakening settings change that passed the cooling-off (D11). */
  kind: z.enum(['override', 'edit']).optional(),
  coolingOffCompletedSec: z.number().nonnegative(),
  incognito: z.boolean(),
});

export const DailyStatsSchema = z.object({
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  blockedAttempts: z.number().int().nonnegative(),
  estimatedSecondsSaved: z.number().nonnegative(),
  overrideCount: z.number().int().nonnegative(),
  overrideMinutesGranted: z.number().nonnegative(),
  hourlyBlocks: z.array(z.number().int().nonnegative()).length(24),
  domainBlocks: z.record(z.string(), z.number().int().nonnegative()),
  domainTimeSpentSec: z.record(z.string(), z.number().nonnegative()),
  /** Seconds metered per allowance set (D3). */
  setTimeSpentSec: z.record(z.string(), z.number().nonnegative()),
  overrideCategoryCounts: z.partialRecord(OverrideCategorySchema, z.number().int().nonnegative()),
});

export const PrefsSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']),
  distractionCostSec: z.number().int().min(0).max(3600),
  idleSeconds: z.number().int().min(15).max(600),
  shareTopDomains: z.boolean(),
  onboardingDone: z.boolean(),
});

// --- Engine state persisted by the service worker (S3) -------------------------------------------------

const id12 = z.string().regex(/^[A-Za-z0-9_-]{12}$/);

/** D22: a metered tab credits every matching allowance set, so the target carries `setIds[]` (never one `setId`) and `audible`. */
export const MeterTargetSchema = z.object({
  tabId: z.number().int(),
  domain: z.string(),
  setIds: z.array(id12).min(1).max(64),
  audible: z.boolean(),
});

/** The live meter record (session area): the live state of the allowance meter. */
export const MeterStateSchema = z.object({
  target: MeterTargetSchema.nullable(),
  idle: z.enum(['active', 'idle', 'locked']),
  startedAt: z.number().nonnegative().nullable(),
});

/** The meter crash checkpoint (local area): written on every tick so a browser crash loses at most one tick (architecture.md 5.3). */
export const MeterCkptSchema = MeterTargetSchema.extend({
  startedAt: z.number().nonnegative(),
  ckptAt: z.number().nonnegative(),
});

/** One gate record per tab and scope (session area). `endsAt` is informational; the service worker recomputes cooling-off. */
export const GateRecordSchema = z.object({
  startedAt: z.number().nonnegative(),
  endsAt: z.number().nonnegative(),
  scope: z.string().max(512),
  /** The blocked URL, kept only in session storage (memory) so override.request can re-evaluate it. */
  url: z.string().max(8192),
  attemptNo: z.number().int().positive(),
});

export const DEGRADED_REASONS = ['dnr_update_failed', 'regex_quota', 'state_corrupt', 'read_only'] as const;
/** The engine degraded flag (local area): the popup and options banner read this. Layer 2 keeps enforcing while it is set. */
export const DegradedSchema = z.object({
  reason: z.enum(DEGRADED_REASONS),
  at: z.number().nonnegative(),
  detail: z.string().max(300).optional(),
});

/** The sync mirror state (local area). `paused` means local keeps working and nothing is written to sync (I-STO-01). */
export const SyncStatusSchema = z.object({
  state: z.enum(['off', 'ok', 'paused']),
  reason: z.enum(['quota', 'write_failed']).optional(),
  message: z.string().max(300).optional(),
  at: z.number().nonnegative(),
  lastWriteAt: z.number().nonnegative(),
  bytes: z.number().nonnegative(),
  items: z.number().int().nonnegative(),
  rev: z.number().int().nonnegative(),
  hash: z.string(),
});

export const LastReconcileSchema = z.object({
  at: z.number().nonnegative(),
  reason: z.string().max(40),
  durationMs: z.number().nonnegative(),
  redirectRules: z.number().int().nonnegative(),
  allowRules: z.number().int().nonnegative(),
  hash: z.string(),
  changed: z.boolean(),
});
