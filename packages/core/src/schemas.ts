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
  durationMin: z.number().int().positive(),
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
