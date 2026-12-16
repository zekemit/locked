import { useId } from 'react';
import { ChartTable } from './ChartTable.tsx';

export interface BarRow {
  label: string;
  value: number;
}

export interface HBarsProps {
  title: string;
  rows: readonly BarRow[];
  unit: string;
  /** Hard cap: more than eight rows stops being scannable. */
  maxRows?: number;
  width?: number;
}

const ROW_H = 28;

/** Ranked horizontal bars with the value printed at the end of every row, so colour carries nothing. */
export function HBars({ title, rows, unit, maxRows = 8, width = 360 }: HBarsProps) {
  const id = useId();
  const shown = rows.slice(0, Math.min(8, maxRows));
  const max = Math.max(1, ...shown.map((r) => r.value));
  const labelW = 120;
  const valueW = 40;
  const trackW = width - labelW - valueW - 8;
  const height = Math.max(ROW_H, shown.length * ROW_H);
  return (
    <figure data-testid="chart-hbars">
      <svg className="lk-chart" role="img" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-labelledby={`${id}t ${id}d`}>
        <title id={`${id}t`}>{title}</title>
        <desc id={`${id}d`}>{shown.length === 0 ? 'No data yet.' : `${shown.length} rows. Top: ${shown[0]?.label} with ${shown[0]?.value} ${unit}.`}</desc>
        {shown.map((r, i) => {
          const y = i * ROW_H;
          const w = Math.max(r.value > 0 ? 2 : 0, (r.value / max) * trackW);
          return (
            <g key={r.label}>
              <text x="0" y={y + 17}>{r.label.length > 17 ? `${r.label.slice(0, 16)}…` : r.label}</text>
              <rect className="lk-hbars__track" x={labelW} y={y + 8} width={trackW} height="8" rx="2" />
              <rect className="lk-hbars__bar" x={labelW} y={y + 8} width={w} height="8" rx="2" />
              <text x={width} y={y + 17} textAnchor="end">{r.value}</text>
            </g>
          );
        })}
      </svg>
      <ChartTable summary="View as table" caption={title} columns={['Domain', unit]} rows={shown.map((r) => [r.label, r.value])} />
    </figure>
  );
}
