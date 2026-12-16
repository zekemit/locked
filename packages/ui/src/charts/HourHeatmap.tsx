import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChartTable } from './ChartTable.tsx';

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface HourHeatmapProps {
  title: string;
  /** 7 rows (Sunday first) by 24 hours. */
  grid: readonly (readonly number[])[];
  unit: string;
}

const CELL = 14;
const GAP = 2;
const LEFT = 30;
const TOP = 14;

export const bucketOf = (v: number, max: number): 0 | 1 | 2 | 3 | 4 | 5 => (v <= 0 || max <= 0 ? 0 : (Math.min(5, Math.max(1, Math.ceil((v / max) * 5))) as 1 | 2 | 3 | 4 | 5));
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

/**
 * 7 x 24 grid. A single roving tab stop, arrow keys move, the readout line speaks the exact number.
 * Five greys plus the printed number in the readout and the table: shade is never the only carrier.
 */
export function HourHeatmap({ title, grid, unit }: HourHeatmapProps) {
  const id = useId();
  const [cur, setCur] = useState<[number, number]>([0, 0]);
  const [shown, setShown] = useState<[number, number] | null>(null);
  const refs = useRef(new Map<string, SVGRectElement>());
  const max = Math.max(0, ...grid.flat());
  const peak = grid.flatMap((row, d) => row.map((v, h) => ({ d, h, v }))).reduce((a, b) => (b.v > a.v ? b : a), { d: 0, h: 0, v: 0 });
  const w = LEFT + 24 * (CELL + GAP);
  const h = TOP + 7 * (CELL + GAP);
  const valueAt = (d: number, hr: number) => grid[d]?.[hr] ?? 0;
  const focusCell = (d: number, hr: number) => {
    setCur([d, hr]);
    setShown([d, hr]);
    refs.current.get(`${d}:${hr}`)?.focus();
  };
  const onKey = (e: KeyboardEvent, d: number, hr: number) => {
    const move: Record<string, [number, number]> = { ArrowRight: [d, Math.min(23, hr + 1)], ArrowLeft: [d, Math.max(0, hr - 1)], ArrowDown: [Math.min(6, d + 1), hr], ArrowUp: [Math.max(0, d - 1), hr], Home: [d, 0], End: [d, 23] };
    const t = move[e.key];
    if (!t) return;
    e.preventDefault();
    focusCell(t[0], t[1]);
  };
  const sel = shown ?? null;
  const readout = sel ? `${WEEKDAYS[sel[0]]} ${hourLabel(sel[1])}: ${valueAt(sel[0], sel[1])} ${unit}` : max === 0 ? 'No blocked attempts in this period.' : `Busiest: ${WEEKDAYS[peak.d]} ${hourLabel(peak.h)}, ${peak.v} ${unit}.`;
  return (
    <figure data-testid="chart-heatmap">
      <svg className="lk-chart" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="grid" aria-labelledby={`${id}t`} aria-describedby={`${id}d`}>
        <title id={`${id}t`}>{title}</title>
        <desc id={`${id}d`}>{max === 0 ? 'No data yet.' : `Peak ${peak.v} ${unit} on ${WEEKDAYS[peak.d]} at ${hourLabel(peak.h)}.`}</desc>
        {[0, 6, 12, 18].map((hr) => (
          <text key={hr} x={LEFT + hr * (CELL + GAP)} y="9" aria-hidden="true">{hourLabel(hr).slice(0, 2)}</text>
        ))}
        {WEEKDAYS.map((name, d) => (
          <g key={name} role="row" aria-label={name}>
            <text x="0" y={TOP + d * (CELL + GAP) + 11} aria-hidden="true">{name}</text>
            {Array.from({ length: 24 }, (_, hr) => {
              const v = valueAt(d, hr);
              const isCur = cur[0] === d && cur[1] === hr;
              return (
                <rect
                  key={hr}
                  ref={(el) => {
                    if (el) refs.current.set(`${d}:${hr}`, el);
                    else refs.current.delete(`${d}:${hr}`);
                  }}
                  role="gridcell"
                  aria-label={`${name} ${hourLabel(hr)}, ${v} ${unit}`}
                  tabIndex={isCur ? 0 : -1}
                  className={`lk-heat__cell lk-heat-${bucketOf(v, max)}${v > 0 && v === max ? ' lk-heat__cell--max' : ''}`}
                  x={LEFT + hr * (CELL + GAP)}
                  y={TOP + d * (CELL + GAP)}
                  width={CELL}
                  height={CELL}
                  rx="2"
                  onFocus={() => {
                    setCur([d, hr]);
                    setShown([d, hr]);
                  }}
                  onMouseEnter={() => setShown([d, hr])}
                  onMouseLeave={() => setShown(null)}
                  onKeyDown={(e) => onKey(e, d, hr)}
                />
              );
            })}
          </g>
        ))}
      </svg>
      <div className="lk-heat__readout" role="status" aria-live="polite" data-testid="heat-readout">{readout}</div>
      <div className="lk-heat__legend" aria-hidden="true">
        <span>Fewer</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <svg key={n} viewBox="0 0 16 16"><rect className={`lk-heat-${n}`} width="16" height="16" rx="2" /></svg>
        ))}
        <span>More</span>
      </div>
      <ChartTable
        summary="View as table"
        caption={title}
        columns={['Weekday', ...Array.from({ length: 24 }, (_, i) => String(i))]}
        rows={WEEKDAYS.map((name, d) => [name, ...Array.from({ length: 24 }, (_, hr) => valueAt(d, hr))])}
      />
    </figure>
  );
}
