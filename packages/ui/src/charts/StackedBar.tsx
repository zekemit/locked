import { useId } from 'react';
import { ChartTable } from './ChartTable.tsx';

export interface StackPart {
  label: string;
  value: number;
}

export interface StackedBarProps {
  title: string;
  parts: readonly StackPart[];
  unit: string;
  width?: number;
}

/** One 100% bar, at most six greys. The legend names every part with its number, so it never relies on shade alone. */
export function StackedBar({ title, parts, unit, width = 360 }: StackedBarProps) {
  const id = useId();
  const shown = parts.filter((p) => p.value > 0).slice(0, 6);
  const total = shown.reduce((a, p) => a + p.value, 0);
  let x = 0;
  return (
    <figure data-testid="chart-stack">
      <svg className="lk-chart" role="img" width={width} height="16" viewBox={`0 0 ${width} 16`} aria-labelledby={`${id}t ${id}d`}>
        <title id={`${id}t`}>{title}</title>
        <desc id={`${id}d`}>{total === 0 ? 'No data yet.' : shown.map((p) => `${p.label} ${p.value}`).join(', ') + `, ${total} ${unit} in total.`}</desc>
        <rect className="lk-hbars__track" x="0" y="0" width={width} height="16" rx="3" />
        {shown.map((p, i) => {
          const w = (p.value / total) * width;
          const seg = <rect key={p.label} className={`lk-stack__seg-${i}`} x={x} y="0" width={Math.max(0, w - (i < shown.length - 1 ? 1 : 0))} height="16" />;
          x += w;
          return seg;
        })}
      </svg>
      <ul className="lk-stack__list">
        {shown.map((p, i) => (
          <li key={p.label}>
            <span className={`lk-stack__swatch lk-stack__swatch-${i}`} aria-hidden="true" />
            <span>{p.label}</span>
            <span className="lk-mono lk-secondary">{p.value} · {Math.round((p.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
      <ChartTable summary="View as table" caption={title} columns={['Reason', unit]} rows={shown.map((p) => [p.label, p.value])} />
    </figure>
  );
}
