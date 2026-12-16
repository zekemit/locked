import { describe, expect, it } from 'vitest';
import {
  capOverrideLog,
  emptyStats,
  estimatedSecondsSaved,
  externalSummary,
  heatmap,
  pruneStatsKeys,
  recordBlockAttempt,
  recordOverride,
  rollup,
  streak,
  type DedupeMap,
} from '../../src/stats/reducers.ts';
import { addDays } from '../../src/schedule/localClock.ts';
import type { DailyStats, OverrideLog } from '../../src/types.ts';
import { DEFAULT_PREFS } from '../../src/types.ts';

const D = '2026-06-10';
const ev = (over = {}) => ({ hour: 9, domain: 'reddit.com', tabId: 1, scope: 'reddit.com', now: 1_000_000, ...over });
const day = (dateKey: string, over: Partial<DailyStats> = {}): DailyStats => ({ ...emptyStats(dateKey), ...over });

describe('U-STA-01 recordBlockAttempt', () => {
  it('increments the hour bucket, the attempt count and the domain count', () => {
    const r = recordBlockAttempt(emptyStats(D), ev(), {}, 300);
    expect(r.counted).toBe(true);
    expect(r.stats.blockedAttempts).toBe(1);
    expect(r.stats.hourlyBlocks[9]).toBe(1);
    expect(r.stats.hourlyBlocks).toHaveLength(24);
    expect(r.stats.domainBlocks).toEqual({ 'reddit.com': 1 });
    expect(r.stats.estimatedSecondsSaved).toBe(300);
  });
  it('dedupes per (tabId, scope) within 60 s so gate reloads do not inflate counts', () => {
    let stats = emptyStats(D);
    let dedupe: DedupeMap = {};
    const step = (e: ReturnType<typeof ev>) => {
      const r = recordBlockAttempt(stats, e, dedupe, 300);
      stats = r.stats;
      dedupe = r.dedupe;
      return r.counted;
    };
    expect(step(ev({ now: 1_000_000 }))).toBe(true);
    expect(step(ev({ now: 1_030_000 }))).toBe(false); // reload 30 s later
    expect(step(ev({ now: 1_059_999 }))).toBe(false);
    expect(step(ev({ now: 1_060_000 }))).toBe(true); // 60 s after the counted attempt
    expect(step(ev({ now: 1_061_000, tabId: 2 }))).toBe(true); // other tab
    expect(step(ev({ now: 1_062_000, scope: 'x.com', domain: 'x.com' }))).toBe(true); // other scope
    expect(stats.blockedAttempts).toBe(4);
  });
  it('prunes stale dedupe entries so storage.session stays small', () => {
    let dedupe: DedupeMap = {};
    for (let i = 0; i < 50; i++) dedupe = recordBlockAttempt(emptyStats(D), ev({ tabId: i, now: 1_000_000 }), dedupe, 300).dedupe;
    expect(Object.keys(dedupe)).toHaveLength(50);
    dedupe = recordBlockAttempt(emptyStats(D), ev({ tabId: 99, now: 1_200_000 }), dedupe, 300).dedupe;
    expect(Object.keys(dedupe)).toHaveLength(1);
  });
  it('is pure', () => {
    const base = emptyStats(D);
    const snapshot = JSON.stringify(base);
    recordBlockAttempt(base, ev(), {}, 300);
    expect(JSON.stringify(base)).toBe(snapshot);
  });
});

describe('U-STA-02 recordOverride', () => {
  it('updates count, minutes and category counts together', () => {
    let s = recordBlockAttempt(emptyStats(D), ev(), {}, 300).stats;
    s = recordOverride(s, { minutes: 15, category: 'urgent_work' }, 300);
    s = recordOverride(s, { minutes: 5, category: 'urgent_work' }, 300);
    s = recordOverride(s, { minutes: 30, category: 'other' }, 300);
    expect(s.overrideCount).toBe(3);
    expect(s.overrideMinutesGranted).toBe(50);
    expect(s.overrideCategoryCounts).toEqual({ urgent_work: 2, other: 1 });
    expect(s.estimatedSecondsSaved).toBe(0); // (1 attempt - 3 overrides) clamped
  });
});

describe('U-STA-03 rollups and heatmap', () => {
  const byDate = {
    '2026-06-10': day('2026-06-10', { blockedAttempts: 3, hourlyBlocks: hours({ 9: 2, 14: 1 }), domainBlocks: { 'a.com': 3 } }),
    '2026-06-08': day('2026-06-08', { blockedAttempts: 2, hourlyBlocks: hours({ 9: 2 }), overrideCount: 1, overrideMinutesGranted: 15, domainBlocks: { 'a.com': 1, 'b.com': 1 } }),
  };
  function hours(m: Record<number, number>) {
    return Array.from({ length: 24 }, (_, h) => m[h] ?? 0);
  }
  it('zero-fills empty days and totals equal the sum of days', () => {
    const r = rollup(byDate, '2026-06-10', 7);
    expect(r.days.map((d) => d.dateKey)).toEqual(['2026-06-04', '2026-06-05', '2026-06-06', '2026-06-07', '2026-06-08', '2026-06-09', '2026-06-10']);
    expect(r.days[0]).toEqual(emptyStats('2026-06-04'));
    expect(r.totals.blockedAttempts).toBe(5);
    expect(r.totals.blockedAttempts).toBe(r.days.reduce((n, d) => n + d.blockedAttempts, 0));
    expect(r.totals.overrideCount).toBe(1);
    expect(r.totals.overrideMinutesGranted).toBe(15);
    expect(r.topDomains).toEqual([{ domain: 'a.com', blocks: 4 }, { domain: 'b.com', blocks: 1 }]);
  });
  it('30 day rollup spans month boundaries', () => {
    const r = rollup(byDate, '2026-06-10', 30);
    expect(r.days).toHaveLength(30);
    expect(r.days[0]?.dateKey).toBe(addDays('2026-06-10', -29));
  });
  it('heatmap is 7x24 by local weekday and hour', () => {
    const h = heatmap(rollup(byDate, '2026-06-10', 7).days);
    expect(h).toHaveLength(7);
    for (const row of h) expect(row).toHaveLength(24);
    // 2026-06-10 is a Wednesday (3), 2026-06-08 a Monday (1)
    expect(h[3]![9]).toBe(2);
    expect(h[3]![14]).toBe(1);
    expect(h[1]![9]).toBe(2);
    expect(h.flat().reduce((a, b) => a + b, 0)).toBe(5);
  });
});

describe('U-STA-04 estimatedSecondsSaved', () => {
  it('(attempts - overrides) * cost, clamped at 0', () => {
    expect(estimatedSecondsSaved(10, 2, 300)).toBe(2400);
    expect(estimatedSecondsSaved(2, 5, 300)).toBe(0);
    expect(estimatedSecondsSaved(0, 0, 300)).toBe(0);
    expect(estimatedSecondsSaved(4, 1, 0)).toBe(0);
  });
});

describe('U-STA-05 streak', () => {
  const enforced = (k: string, over: Partial<DailyStats> = {}) => day(k, { blockedAttempts: 2, hourlyBlocks: Array.from({ length: 24 }, (_, h) => (h === 9 ? 2 : 0)), ...over });
  it('counts consecutive past days with enforcement and zero overrides', () => {
    const m = { '2026-06-09': enforced('2026-06-09'), '2026-06-08': enforced('2026-06-08'), '2026-06-07': enforced('2026-06-07') };
    expect(streak(m, '2026-06-10')).toBe(3);
  });
  it('an in-progress today neither breaks nor extends the streak until it has an attempt', () => {
    const m = { '2026-06-09': enforced('2026-06-09'), '2026-06-08': enforced('2026-06-08') };
    expect(streak(m, '2026-06-10')).toBe(2);
    expect(streak({ ...m, '2026-06-10': enforced('2026-06-10') }, '2026-06-10')).toBe(3);
  });
  it('an override today breaks the streak to zero', () => {
    const m = { '2026-06-09': enforced('2026-06-09'), '2026-06-10': enforced('2026-06-10', { overrideCount: 1 }) };
    expect(streak(m, '2026-06-10')).toBe(0);
  });
  it('a gap day or an override day ends the run', () => {
    const gap = { '2026-06-09': enforced('2026-06-09'), '2026-06-07': enforced('2026-06-07') };
    expect(streak(gap, '2026-06-10')).toBe(1);
    const ov = { '2026-06-09': enforced('2026-06-09'), '2026-06-08': enforced('2026-06-08', { overrideCount: 2 }), '2026-06-07': enforced('2026-06-07') };
    expect(streak(ov, '2026-06-10')).toBe(1);
  });
  it('is calendar based, so DST changes never create or hide a day', () => {
    const m = { '2026-03-09': enforced('2026-03-09'), '2026-03-08': enforced('2026-03-08'), '2026-03-07': enforced('2026-03-07') };
    expect(streak(m, '2026-03-10')).toBe(3);
    const f = { '2026-11-02': enforced('2026-11-02'), '2026-11-01': enforced('2026-11-01'), '2026-10-31': enforced('2026-10-31') };
    expect(streak(f, '2026-11-03')).toBe(3);
  });
  it('empty history is zero', () => expect(streak({}, '2026-06-10')).toBe(0));
});

describe('U-STA-06 retention', () => {
  it('prunes stats keys beyond 400 days', () => {
    const today = '2026-12-16';
    const keep = addDays(today, -400);
    const drop = addDays(today, -401);
    const keys = [`stats:${today}`, `stats:${keep}`, `stats:${drop}`, 'stats:2020-01-01', 'cfg:v'];
    // result is sorted oldest first
    expect(pruneStatsKeys(keys, today)).toEqual(['stats:2020-01-01', `stats:${drop}`]);
  });
  it('caps the override log at 5,000 entries and drops the oldest', () => {
    const logs: OverrideLog[] = Array.from({ length: 5_003 }, (_, i) => ({
      id: String(i).padStart(12, '0'),
      timestamp: i,
      domain: 'a.com',
      attemptedUrl: 'https://a.com/',
      ruleId: 'r',
      setId: 's',
      category: 'other',
      reason: 'x',
      durationMin: 5,
      coolingOffCompletedSec: 10,
      incognito: false,
    }));
    const capped = capOverrideLog([...logs].reverse());
    expect(capped).toHaveLength(5_000);
    expect(capped[0]?.timestamp).toBe(3);
    expect(capped.at(-1)?.timestamp).toBe(5_002);
  });
});

describe('U-STA-07 external summary projection', () => {
  const base = rollup(
    {
      '2026-06-10': day('2026-06-10', { blockedAttempts: 3, hourlyBlocks: Array.from({ length: 24 }, (_, h) => (h === 9 ? 3 : 0)), domainBlocks: { 'secret-site.example': 3 }, overrideCategoryCounts: { urgent_work: 1 }, overrideCount: 1 }),
    },
    '2026-06-10',
    7,
  );
  it('contains no URL or domain strings unless shareTopDomains is true', () => {
    const s = externalSummary(base, { ...DEFAULT_PREFS, shareTopDomains: false });
    const json = JSON.stringify(s);
    expect(json).not.toContain('secret-site');
    expect(json).not.toMatch(/https?:\/\//);
    expect(s).not.toHaveProperty('topDomains');
    expect(s.totals.blockedAttempts).toBe(3);
    expect(s.overrideCategoryCounts).toEqual({ urgent_work: 1 });
    expect(s.hourlyBlocks[9]).toBe(3);
    expect(s.weekdayHour).toHaveLength(7);
  });
  it('includes the top domains only when shared', () => {
    const s = externalSummary(base, { ...DEFAULT_PREFS, shareTopDomains: true });
    expect(s.topDomains).toEqual([{ domain: 'secret-site.example', blocks: 3 }]);
  });
});
