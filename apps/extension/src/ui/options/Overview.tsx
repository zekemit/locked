import { useMemo, useState } from 'react';
import { heatmap, rollup, streak, type OverrideLog } from '@locked/core';
import { CATEGORY_LABEL, HBars, HourHeatmap, SegmentedControl, Sparkline, StackedBar } from '@locked/ui';
import { fmtDuration, fmtWhen } from '../format.ts';
import type { PageData, Snapshot } from '../data.ts';

type Range = '7' | '30' | '90';

export const localDateKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function Overview({ data, snap }: { data: PageData; snap: Snapshot | null }) {
  const [range, setRange] = useState<Range>('30');
  const today = localDateKey(snap?.now ?? Date.now());
  const days = Number(range);
  const roll = useMemo(() => rollup(data.stats, today, days), [data.stats, today, days]);
  const grid = useMemo(() => heatmap(roll.days), [roll]);
  const run = streak(data.stats, today);
  const empty = roll.totals.blockedAttempts === 0 && roll.totals.overrideCount === 0;
  const reasons = Object.entries(roll.overrideCategoryCounts).map(([k, v]) => ({ label: CATEGORY_LABEL[k as keyof typeof CATEGORY_LABEL] ?? k, value: v ?? 0 }));
  const recent: OverrideLog[] = data.logs.slice(0, 5);

  return (
    <div className="opt-page" data-testid="overview" data-empty={empty}>
      <header className="opt-page__head">
        <h1 className="lk-h1">Overview</h1>
        <SegmentedControl label="Range" value={range} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} onChange={setRange} />
      </header>

      {empty ? (
        <section className="opt-empty" data-testid="empty-overview">
          <p className="opt-empty__title">{data.sets.length === 0 ? 'Nothing is blocked yet.' : 'Quiet so far.'}</p>
          <p className="lk-secondary">{data.sets.length === 0 ? 'Add a block set and your numbers will start here. Everything stays on this device.' : 'No blocked attempts in this range. Your numbers appear as soon as one happens.'}</p>
          <a className="lk-btn lk-btn--primary" href="#/sets">{data.sets.length === 0 ? 'Create a block set' : 'Review block sets'}</a>
        </section>
      ) : (
        <>
          <dl className="opt-kpis">
            <Kpi label="Blocked attempts" value={String(roll.totals.blockedAttempts)} />
            <Kpi label="Time saved (estimate)" value={fmtDuration(roll.totals.estimatedSecondsSaved)} />
            <Kpi label="Overrides" value={String(roll.totals.overrideCount)} />
            <Kpi label="Day streak" value={String(run)} />
          </dl>
          <section className="opt-card">
            <h2 className="lk-label">Blocked attempts per day</h2>
            <Sparkline title="Blocked attempts per day" unit="attempts" width={560} height={64} points={roll.days.map((d) => ({ label: d.dateKey, value: d.blockedAttempts }))} />
          </section>
          <section className="opt-card">
            <h2 className="lk-label">When you reach for blocked sites</h2>
            <HourHeatmap title="Blocked attempts by weekday and hour" grid={grid} unit="attempts" />
          </section>
          <div className="opt-two">
            <section className="opt-card">
              <h2 className="lk-label">Most blocked</h2>
              <HBars title="Most blocked domains" unit="attempts" rows={roll.topDomains.map((d) => ({ label: d.domain, value: d.blocks }))} />
            </section>
            <section className="opt-card">
              <h2 className="lk-label">Why you overrode</h2>
              {reasons.length > 0 ? <StackedBar title="Override reasons" unit="overrides" parts={reasons} /> : <p className="lk-secondary">No overrides in this range.</p>}
            </section>
          </div>
        </>
      )}

      <section className="opt-card" data-testid="journal-preview">
        <div className="opt-card__head">
          <h2 className="lk-label">Recent journal</h2>
          <a className="lk-btn lk-btn--text" href="#/journal">Open journal</a>
        </div>
        {recent.length === 0 ? (
          <p className="lk-secondary">Overrides and weakened blocks are written here, so you can look back honestly.</p>
        ) : (
          <ul className="opt-list">
            {recent.map((l) => (
              <li key={l.id}>
                <span className="lk-mono lk-secondary">{fmtWhen(l.timestamp)}</span>
                <span>{l.kind === 'edit' ? l.reason : `${l.domain}: ${CATEGORY_LABEL[l.category]}`}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="opt-kpi">
      <dt className="lk-label lk-secondary">{label}</dt>
      <dd className="opt-kpi__value lk-mono">{value}</dd>
    </div>
  );
}

