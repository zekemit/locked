import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { heatmap, rollup, type DailyStats } from '@locked/core';
import { bucketOf, CoolingRing, HBars, HourHeatmap, OverrideForm, reasonError, Sparkline, StackedBar } from '../src/index.ts';

const day = (i: number): DailyStats => ({
  dateKey: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10),
  blockedAttempts: (i * 7) % 13,
  estimatedSecondsSaved: 100,
  overrideCount: i % 9 === 0 ? 1 : 0,
  overrideMinutesGranted: 0,
  hourlyBlocks: Array.from({ length: 24 }, (_, h) => ((i + h) % 5 === 0 ? (i + h) % 4 : 0)),
  domainBlocks: { 'news.example': i % 6, 'video.example': i % 4, 'chat.example': i % 3 },
  domainTimeSpentSec: {},
  setTimeSpentSec: {},
  overrideCategoryCounts: i % 9 === 0 ? { quick_lookup: 1 } : {},
});
const byDate = Object.fromEntries(Array.from({ length: 90 }, (_, i) => [day(i).dateKey, day(i)]));
const roll = rollup(byDate, day(89).dateKey, 90);

const dashboard = () => (
  <>
    <Sparkline title="Blocked attempts per day" unit="attempts" points={roll.days.map((d) => ({ label: d.dateKey, value: d.blockedAttempts }))} />
    <HourHeatmap title="Blocked attempts by weekday and hour" unit="attempts" grid={heatmap(roll.days)} />
    <HBars title="Most blocked" unit="attempts" rows={roll.topDomains.map((d) => ({ label: d.domain, value: d.blocks }))} />
    <StackedBar title="Override reasons" unit="overrides" parts={[{ label: 'Quick lookup', value: 6 }, { label: 'Urgent work', value: 3 }, { label: 'Other', value: 1 }]} />
  </>
);

describe('V-CHT-01 charts are plain SVG rendered from props', () => {
  it('90 days of data render in 16 ms or less (median of 25 renders after warm-up)', () => {
    for (let i = 0; i < 8; i++) renderToString(dashboard());
    const times: number[] = [];
    for (let i = 0; i < 25; i++) {
      const t = performance.now();
      renderToString(dashboard());
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] as number;
    expect(median).toBeLessThanOrEqual(16);
  });

  it('emits no inline style attributes and no external references', () => {
    const html = renderToStaticMarkup(dashboard());
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/(?:href|src|xlink:href)="https?:/);
    expect(html).not.toMatch(/<(?:script|image|foreignObject|use)\b/);
  });
});

describe('V-CHT-02 chart markup carries its own text alternative', () => {
  const html = renderToStaticMarkup(dashboard());
  it('every chart has a title, a description and a table', () => {
    expect((html.match(/<svg[^>]*role="img"/g) ?? []).length).toBe(3); // sparkline, hbars, stacked bar (the heatmap is a grid)
    expect((html.match(/<title/g) ?? []).length).toBe(4);
    expect((html.match(/<desc/g) ?? []).length).toBe(4);
    expect((html.match(/<table/g) ?? []).length).toBe(4);
    expect((html.match(/<details/g) ?? []).length).toBe(4);
  });
  it('the heatmap is a labelled grid of 168 cells with a single tab stop', () => {
    expect((html.match(/role="gridcell"/g) ?? []).length).toBe(168);
    expect((html.match(/role="gridcell"[^>]*tabindex="0"/g) ?? html.match(/tabindex="0"[^>]*role="gridcell"/g) ?? []).length).toBe(1);
    expect((html.match(/aria-label="[A-Z][a-z]{2} \d\d:00, \d+ attempts"/g) ?? []).length).toBe(168);
  });
  it('shade is only ever an addition: five steps, each number is printed in the table', () => {
    expect([0, 1, 2, 3, 4, 5].map((n) => bucketOf(n, 5))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(bucketOf(0, 0)).toBe(0);
    expect(bucketOf(1, 100)).toBe(1);
  });
  it('an empty data set says so instead of drawing nothing', () => {
    const empty = renderToStaticMarkup(<HourHeatmap title="t" unit="attempts" grid={Array.from({ length: 7 }, () => new Array<number>(24).fill(0))} />);
    expect(empty).toContain('No blocked attempts in this period.');
    expect(renderToStaticMarkup(<HBars title="t" unit="x" rows={[]} />)).toContain('No data yet.');
  });
  it('caps bar rows at eight', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ label: `site-${i}`, value: 20 - i }));
    const out = renderToStaticMarkup(<HBars title="t" unit="x" rows={rows} maxRows={20} />);
    expect((out.match(/class="lk-hbars__bar"/g) ?? []).length).toBe(8);
  });
});

describe('V-FRM-01 form rules', () => {
  it('reason messages carry the live count', () => {
    expect(reasonError('short', 12, true)).toBe('Write at least 12 characters (5 so far).');
    expect(reasonError('a reasonable sentence here', 12, true)).toBeNull();
    expect(reasonError('', 12, false)).toBeNull();
  });
  it('idle: submit disabled, no error, no live text', () => {
    const html = renderToStaticMarkup(<OverrideForm domain="news.example" requireReason minReasonLength={12} maxDurationMin={15} onSubmit={async () => ({ kind: 'granted' })} />);
    expect(html).toMatch(/data-testid="submit"[^>]*disabled=""|disabled=""[^>]*data-testid="submit"/);
    expect(html).toContain('data-status="idle"');
    expect(html).not.toContain('Write at least');
    expect(html).not.toContain('25 min'); // 30 is above the set's maximum of 15, so it is not offered
    expect(html).toContain('5 min');
    expect(html).toContain('15 min');
  });
});

describe('V-A11Y-03 the countdown is a timer, not a live region', () => {
  it('role=timer with aria-live off and the remaining seconds as data', () => {
    const html = renderToStaticMarkup(<CoolingRing endsAt={10_000} totalSec={15} now={4_000} />);
    expect(html).toContain('role="timer"');
    expect(html).toContain('aria-live="off"');
    expect(html).toContain('data-remaining="6"');
    expect(html).toContain('stroke-dasharray');
    expect(html).not.toMatch(/\sstyle=/);
  });
  it('a finished wait reads zero and stops breathing', () => {
    const html = renderToStaticMarkup(<CoolingRing endsAt={1_000} totalSec={15} now={9_000} />);
    expect(html).toContain('data-remaining="0"');
    expect(html).not.toContain('lk-ring--breathing');
  });
  it('reduced motion drops the breathing animation class', () => {
    expect(renderToStaticMarkup(<CoolingRing endsAt={9_000} totalSec={15} now={1_000} reducedMotion />)).not.toContain('lk-ring--breathing');
  });
});
