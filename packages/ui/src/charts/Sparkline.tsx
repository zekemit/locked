import { useId } from 'react';
import { ChartTable } from './ChartTable.tsx';

export interface SparkPoint {
  label: string;
  value: number;
}

export interface SparklineProps {
  title: string;
  points: readonly SparkPoint[];
  unit: string;
  width?: number;
  height?: number;
}

/** One monochrome line, endpoint marked, no axes. SVG presentation attributes only; colour comes from CSS classes. */
export function Sparkline({ title, points, unit, width = 240, height = 48 }: SparklineProps) {
  const id = useId();
  const pad = 4;
  const max = Math.max(1, ...points.map((p) => p.value));
  const step = points.length > 1 ? (width - pad * 2) / (points.length - 1) : 0;
  const xy = points.map((p, i) => [pad + i * step, height - pad - (p.value / max) * (height - pad * 2)] as const);
  const d = xy.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const last = xy[xy.length - 1];
  const total = points.reduce((a, p) => a + p.value, 0);
  const desc = points.length === 0 ? 'No data yet.' : `${points.length} days, ${total} ${unit} in total, peak ${max}.`;
  return (
    <figure data-testid="chart-sparkline">
      <svg className="lk-chart" role="img" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-labelledby={`${id}t ${id}d`}>
        <title id={`${id}t`}>{title}</title>
        <desc id={`${id}d`}>{desc}</desc>
        {points.length > 0 ? <path className="lk-spark__line" d={d} /> : null}
        {last ? <circle className="lk-spark__dot" cx={last[0]} cy={last[1]} r="2.5" /> : null}
      </svg>
      <ChartTable summary="View as table" caption={title} columns={['Day', unit]} rows={points.map((p) => [p.label, p.value])} />
    </figure>
  );
}
