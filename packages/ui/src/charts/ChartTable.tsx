import type { ReactNode } from 'react';

export interface ChartTableProps {
  summary: string;
  caption: string;
  columns: readonly string[];
  rows: ReadonlyArray<readonly ReactNode[]>;
}

/** The text alternative every chart ships with (V-CHT-02): same numbers, in a table, one click away. */
export function ChartTable({ summary, caption, columns, rows }: ChartTableProps) {
  return (
    <details className="lk-details">
      <summary>{summary}</summary>
      {/* A wide table (24 hours across) scrolls inside its own region; the region is focusable so the keyboard can scroll it. */}
      <div className="lk-table-wrap" role="region" aria-label={caption} tabIndex={0}>
        <table className="lk-table">
          <caption className="lk-sr">{caption}</caption>
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={c} scope="col" className={i > 0 ? 'lk-num' : undefined}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((cell, ci) => (ci === 0 ? <th key={ci} scope="row">{cell}</th> : <td key={ci} className="lk-num">{cell}</td>))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
