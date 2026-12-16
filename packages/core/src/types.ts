import type { z } from 'zod';
import type {
  ActiveOverrideSchema,
  BlockRuleSchema,
  BlockSetSchema,
  DailyStatsSchema,
  OverrideCategorySchema,
  OverrideLogSchema,
  PrefsSchema,
  RuleMatchTypeSchema,
  ScheduleDaySchema,
  TimeWindowSchema,
} from './schemas.ts';

export type RuleMatchType = z.infer<typeof RuleMatchTypeSchema>;
export type ScheduleDay = z.infer<typeof ScheduleDaySchema>;
export type TimeWindow = z.infer<typeof TimeWindowSchema>;
export type BlockRule = z.infer<typeof BlockRuleSchema>;
export type BlockSet = z.infer<typeof BlockSetSchema>;
export type OverrideCategory = z.infer<typeof OverrideCategorySchema>;
export type ActiveOverride = z.infer<typeof ActiveOverrideSchema>;
export type OverrideLog = z.infer<typeof OverrideLogSchema>;
export type DailyStats = z.infer<typeof DailyStatsSchema>;
export type Prefs = z.infer<typeof PrefsSchema>;

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  distractionCostSec: 300,
  idleSeconds: 60,
  shareTopDomains: false,
  onboardingDone: false,
};

/** Hosts and paths that can never be blocked, directly or through an ancestor or wildcard (architecture.md section 9). */
export const PROTECTED_TARGETS: ReadonlyArray<{ readonly host: string; readonly path: string | null }> = [
  { host: 'locked.innocloud.net', path: null },
  { host: 'innocloud.net', path: null },
  { host: 'chromewebstore.google.com', path: null },
  { host: 'chrome.google.com', path: '/webstore' },
];
