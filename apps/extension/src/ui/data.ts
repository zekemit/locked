import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BlockRuleSchema,
  BlockSetSchema,
  DailyStatsSchema,
  DegradedSchema,
  K,
  RULES_KEY_PREFIX,
  OverrideLogSchema,
  SyncStatusSchema,
  type ActiveOverride,
  type BlockRule,
  type BlockSet,
  type DailyStats,
  type OverrideLog,
  type Prefs,
  type SyncStatus,
} from '@locked/core';
import { sendCommand } from '../adapters/bus.ts';
import type { Offer } from '../engine/offer.ts';
import { createPageReader, watchStorage } from '../adapters/storageAdapter.ts';

export interface SnapSet {
  id: string;
  name: string;
  mode: BlockSet['mode'];
  enabled: boolean;
  active: boolean;
  rules: number;
  schedules: BlockSet['schedules'];
  dailyAllowanceSec?: number;
  sessionEndsAt?: number;
  coolingOffSec: number;
  requireOverrideReason: boolean;
  minReasonLength: number;
  maxOverrideDurationMin: number;
  usedTodaySec: number;
}

export interface Snapshot {
  now: number;
  readOnly: boolean;
  degraded: { reason: string; at: number; detail?: string } | null;
  sets: SnapSet[];
  prefs: Prefs;
  overrides: ActiveOverride[];
  today: { blockedAttempts: number; overrideCount: number; estimatedSecondsSaved: number };
  tab: null | { blocked: true; scope: string } | { blocked: false; reason: string; allowance?: { setId: string; name: string; remainingSec: number }; offer?: Offer };
}

/** Re-runs `fn` when local storage changes, coalescing bursts. Pages only ever read; the service worker is the one writer. */
function useStorageTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = watchStorage((_c, area) => {
      if (area === 'session') return;
      clearTimeout(timer);
      timer = setTimeout(() => setTick((t) => t + 1), 120);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, []);
  return tick;
}

/** The popup's and the dashboard's one read of engine state: the service worker answers, so every page sees the same truth. */
export function useSnapshot(tabUrl: string | undefined | null): { snap: Snapshot | null; error: string | null; reload: () => void } {
  const tick = useStorageTick();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(0);
  useEffect(() => {
    if (tabUrl === null) return; // still resolving the active tab
    let live = true;
    void sendCommand<Snapshot>({ t: 'state.snapshot', v: 1, ...(tabUrl === undefined ? {} : { tabUrl }) }).then((r) => {
      if (!live) return;
      if (r.ok) {
        setSnap(r.data);
        setError(null);
      } else setError(r.error.message);
    });
    return () => {
      live = false;
    };
  }, [tabUrl, tick, manual]);
  return { snap, error, reload: useCallback(() => setManual((m) => m + 1), []) };
}

export interface PageData {
  sets: BlockSet[];
  rules: Record<string, BlockRule[]>;
  logs: OverrideLog[];
  stats: Record<string, DailyStats>;
  degraded: { reason: string; at: number; detail?: string | undefined } | null;
  sync: SyncStatus | null;
}

const EMPTY: PageData = { sets: [], rules: {}, logs: [], stats: {}, degraded: null, sync: null };

/** Read-only view of the stored configuration, journal and statistics for the dashboard. Invalid entries are skipped, never thrown. */
export function usePageData(): { data: PageData; loaded: boolean } {
  const tick = useStorageTick();
  const [data, setData] = useState<PageData>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const reader = useRef(createPageReader());
  useEffect(() => {
    let live = true;
    void reader.current.get('local', null).then((all) => {
      if (!live) return;
      const sets = BlockSetSchema.array().safeParse(all[K.cfgSets]);
      const rules: Record<string, BlockRule[]> = {};
      const logs: OverrideLog[] = [];
      const stats: Record<string, DailyStats> = {};
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith(RULES_KEY_PREFIX)) {
          const r = BlockRuleSchema.array().safeParse(v);
          if (r.success) rules[k.slice(RULES_KEY_PREFIX.length)] = r.data;
        } else if (/^log:\d{4}-\d{2}$/.test(k)) {
          const l = OverrideLogSchema.array().safeParse(v);
          if (l.success) logs.push(...l.data);
        } else if (/^stats:\d{4}-\d{2}-\d{2}$/.test(k)) {
          const d = DailyStatsSchema.safeParse(v);
          if (d.success) stats[d.data.dateKey] = d.data;
        }
      }
      logs.sort((a, b) => b.timestamp - a.timestamp);
      const deg = DegradedSchema.safeParse(all[K.engine.degraded]);
      const sync = SyncStatusSchema.safeParse(all[K.engine.sync]);
      setData({ sets: sets.success ? sets.data : [], rules, logs, stats, degraded: deg.success ? deg.data : null, sync: sync.success ? sync.data : null });
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [tick]);
  return { data, loaded };
}
