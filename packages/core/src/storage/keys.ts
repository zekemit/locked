import { LockedError } from '../errors.ts';

/**
 * The only place a storage key literal may appear (U-STO-01, lint and grep enforced).
 * Which area a key lives in is part of its contract: local is authoritative, sync is a mirror, session is ephemeral.
 */
export type StorageArea = 'local' | 'sync' | 'session';

const ID = /^[A-Za-z0-9_-]{12}$/;
const id = (v: string, what: string): string => {
  if (!ID.test(v)) throw new LockedError('INVALID_INPUT', `${what} must be 12 characters of A-Z a-z 0-9 _ -`);
  return v;
};
const dateKey = (v: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new LockedError('INVALID_INPUT', 'date key must be YYYY-MM-DD');
  return v;
};
const month = (v: string): string => {
  if (!/^\d{4}-\d{2}$/.test(v)) throw new LockedError('INVALID_INPUT', 'month key must be YYYY-MM');
  return v;
};

export const K = {
  // local (authoritative)
  cfgVersion: 'cfg:v',
  cfgSets: 'cfg:sets',
  cfgRules: (setId: string) => `cfg:rules:${id(setId, 'set id')}`,
  cfgPrefs: 'cfg:prefs',
  ovrActive: 'ovr:active',
  log: (m: string) => `log:${month(m)}`,
  stats: (d: string) => `stats:${dateKey(d)}`,
  meterCkpt: 'meter:ckpt',
  engine: { dnrHash: 'engine:dnrHash', epoch: 'engine:epoch', lastReconcile: 'engine:lastReconcile', degraded: 'engine:degraded', sync: 'engine:sync' },
  quarantine: (ts: number) => `quarantine:${Math.trunc(ts)}`,
  // sync (mirror)
  syncMeta: 's:meta',
  syncSet: (setId: string) => `s:set:${id(setId, 'set id')}`,
  syncRules: (setId: string, n: number) => `s:rules:${id(setId, 'set id')}:${Math.trunc(n)}`,
  syncPrefs: 's:prefs',
  // session (ephemeral)
  gate: (tabId: number, scopeHash: string) => `gate:${Math.trunc(tabId)}:${scopeHash}`,
  meterCur: 'meter:cur',
  matcherSnap: 'matcher:snap',
  extRateLimit: 'ext:rl',
  dedupe: 'dedupe:blocks',
} as const;

/** Prefix shared by every set's rule list (`cfg:rules:<setId>`); pages use it to find the sets whose rules they should read. */
export const RULES_KEY_PREFIX = 'cfg:rules:';

export const STORAGE_KEY_PREFIXES: readonly string[] = ['cfg:', 'ovr:', 'log:', 'stats:', 'meter:', 'engine:', 'quarantine:', 's:', 'gate:', 'matcher:', 'ext:', 'dedupe:'];

export interface KeyPattern {
  readonly area: StorageArea;
  readonly re: RegExp;
}

export const ALL_KEY_PATTERNS: readonly KeyPattern[] = [
  { area: 'local', re: /^cfg:v$/ },
  { area: 'local', re: /^cfg:sets$/ },
  { area: 'local', re: /^cfg:rules:[A-Za-z0-9_-]{12}$/ },
  { area: 'local', re: /^cfg:prefs$/ },
  { area: 'local', re: /^ovr:active$/ },
  { area: 'local', re: /^log:\d{4}-\d{2}$/ },
  { area: 'local', re: /^stats:\d{4}-\d{2}-\d{2}$/ },
  { area: 'local', re: /^meter:ckpt$/ },
  { area: 'local', re: /^engine:dnrHash$/ },
  { area: 'local', re: /^engine:epoch$/ },
  { area: 'local', re: /^engine:lastReconcile$/ },
  { area: 'local', re: /^engine:degraded$/ },
  { area: 'local', re: /^engine:sync$/ },
  { area: 'local', re: /^quarantine:\d+$/ },
  { area: 'sync', re: /^s:meta$/ },
  { area: 'sync', re: /^s:set:[A-Za-z0-9_-]{12}$/ },
  { area: 'sync', re: /^s:rules:[A-Za-z0-9_-]{12}:\d+$/ },
  { area: 'sync', re: /^s:prefs$/ },
  { area: 'session', re: /^gate:\d+:[0-9a-f]{6,32}$/ },
  { area: 'session', re: /^meter:cur$/ },
  { area: 'session', re: /^matcher:snap$/ },
  { area: 'session', re: /^ext:rl$/ },
  { area: 'session', re: /^dedupe:blocks$/ },
];

/** Which area a key belongs to, or null for a key Locked does not own. */
export function areaOf(key: string): StorageArea | null {
  return ALL_KEY_PATTERNS.find((p) => p.re.test(key))?.area ?? null;
}

/** Matches `stats:YYYY-MM-DD` keys; capture 1 is the date. */
export const STATS_KEY_RE = /^stats:(\d{4}-\d{2}-\d{2})$/;
export const QUARANTINE_KEY_RE = /^quarantine:\d+$/;

/** Matches `gate:{tabId}:{scopeHash}` session keys; capture 1 is the tab id. */
export const GATE_KEY_RE = /^gate:(\d+):[0-9a-f]{6,32}$/;
