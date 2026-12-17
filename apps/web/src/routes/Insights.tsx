import { useEffect, useState } from 'react';
import type { ExternalSummary } from '@locked/core';
import { CATEGORY_LABEL, HBars, HourHeatmap, SegmentedControl, Sparkline, StackedBar } from '@locked/ui';
import { getSummary, openDashboard } from '../bridge/client.ts';
import { useExtension } from '../bridge/useExtension.tsx';
import { DetectionPanel } from '../components/DetectionPanel.tsx';

type Range = '7d' | '30d';
type Load = { kind: 'loading' } | { kind: 'ready'; data: ExternalSummary } | { kind: 'error'; message: string };

const hh = (h: number): string => `${String(h).padStart(2, '0')}:00`;

function fmtSaved(sec: number): string {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export default function Insights() {
  const { detection } = useExtension();
  const [range, setRange] = useState<Range>('7d');
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const installed = detection.state === 'installed';

  useEffect(() => {
    if (!installed) return;
    let live = true;
    setLoad({ kind: 'loading' });
    void getSummary(range).then((r) => {
      if (!live) return;
      if (r.kind === 'ok') setLoad({ kind: 'ready', data: r.data });
      else setLoad({ kind: 'error', message: r.kind === 'error' ? r.message : 'Locked did not answer. Check that it is installed and enabled.' });
    });
    return () => {
      live = false;
    };
  }, [installed, range]);

  return (
    <>
      <section className="hub-section" aria-labelledby="i-title">
        <h1 className="hub-h1" id="i-title">Insights</h1>
        <p className="hub-lede hub-measure" data-testid="insights-claim">This page reads from your browser. This site has no server and sends nothing.</p>
      </section>

      {!installed && (
        <section className="hub-section hub-measure" data-testid="insights-needs-ext">
          <p className="lk-secondary">{detection.state === 'checking' ? 'Looking for the extension…' : 'Insights come from the Locked extension in this browser.'}</p>
          <DetectionPanel />
        </section>
      )}

      {installed && (
        <section className="hub-section" aria-label="Your numbers">
          <div className="hub-toolbar">
            <SegmentedControl label="Range" value={range} options={[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }]} onChange={setRange} />
            <button type="button" className="lk-btn lk-btn--text" onClick={() => void openDashboard('overview')}>Open the dashboard</button>
          </div>
          {load.kind === 'loading' && <p className="lk-secondary" role="status" data-testid="insights-loading">Reading from your browser…</p>}
          {load.kind === 'error' && <p className="lk-field__error" role="alert" data-testid="insights-error">{load.message}</p>}
          {load.kind === 'ready' && <Ready data={load.data} />}
        </section>
      )}
    </>
  );
}

function Ready({ data }: { data: ExternalSummary }) {
  const t = data.totals;
  const empty = t.blockedAttempts === 0 && t.overrideCount === 0;
  const reasons = Object.entries(data.overrideCategoryCounts)
    .filter(([, n]) => (n ?? 0) > 0)
    .map(([k, n]) => ({ label: CATEGORY_LABEL[k as keyof typeof CATEGORY_LABEL] ?? k, value: n ?? 0 }));
  return (
    <div className="hub-stack" data-testid="insights-ready">
      <dl className="hub-metrics">
        <div><dt>Blocked attempts</dt><dd className="lk-mono" data-metric>{t.blockedAttempts}</dd></div>
        <div><dt>Overrides</dt><dd className="lk-mono" data-metric>{t.overrideCount}</dd></div>
        <div><dt>Override minutes</dt><dd className="lk-mono" data-metric>{Math.round(t.overrideMinutesGranted)}</dd></div>
        <div><dt>Estimated time saved</dt><dd className="lk-mono" data-metric>{fmtSaved(t.estimatedSecondsSaved)}</dd></div>
      </dl>
      {empty ? (
        <p className="lk-secondary">Charts appear after your first blocked visit.</p>
      ) : (
        <>
          <section className="hub-chart" aria-labelledby="c1">
            <h2 className="lk-label" id="c1">When you reach for blocked sites</h2>
            <HourHeatmap title="Blocked attempts by weekday and hour" grid={data.weekdayHour} unit="attempts" />
          </section>
          <section className="hub-chart" aria-labelledby="c2">
            <h2 className="lk-label" id="c2">By hour of day</h2>
            <Sparkline title="Blocked attempts by hour of day" unit="attempts" width={560} height={64} points={data.hourlyBlocks.map((v, h) => ({ label: hh(h), value: v }))} />
          </section>
          <div className="hub-two">
            <section className="hub-chart" aria-labelledby="c3">
              <h2 className="lk-label" id="c3">Why you overrode</h2>
              {reasons.length > 0 ? <StackedBar title="Override reasons" unit="overrides" parts={reasons} /> : <p className="lk-secondary">No overrides in this range.</p>}
            </section>
            <section className="hub-chart" aria-labelledby="c4">
              <h2 className="lk-label" id="c4">Most blocked sites</h2>
              {data.topDomains ? (
                <HBars title="Most blocked domains" unit="attempts" rows={data.topDomains.map((d) => ({ label: d.domain, value: d.blocks }))} />
              ) : (
                <p className="lk-secondary" data-testid="domains-off">Site names stay in the extension. To see them here, turn on “Share top domains” in the extension’s Settings.</p>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
