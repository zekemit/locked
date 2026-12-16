import { useMemo, useState } from 'react';
import type { OverrideLog } from '@locked/core';
import { Button, CATEGORY_LABEL, Field, SegmentedControl, TextInput } from '@locked/ui';
import { sendCommand } from '../../adapters/bus.ts';
import { fmtWhen } from '../format.ts';

type Kind = 'all' | 'override' | 'edit';

/** A cell that starts with a formula character is prefixed so a spreadsheet never runs it (CSV injection). */
const csvCell = (v: string | number): string => {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function toCsv(logs: readonly OverrideLog[]): string {
  const head = ['time', 'kind', 'site', 'category', 'reason', 'minutes', 'cooling_off_seconds'];
  const rows = logs.map((l) => [new Date(l.timestamp).toISOString(), l.kind ?? 'override', l.domain, l.kind === 'edit' ? '' : l.category, l.reason, l.durationMin, l.coolingOffCompletedSec]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

function download(name: string, mime: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Journal({ logs }: { logs: readonly OverrideLog[] }) {
  const [kind, setKind] = useState<Kind>('all');
  const [q, setQ] = useState('');
  const shown = useMemo(() => logs.filter((l) => (kind === 'all' || (l.kind ?? 'override') === kind) && (q.trim() === '' || `${l.domain} ${l.reason}`.toLowerCase().includes(q.trim().toLowerCase()))), [logs, kind, q]);
  const stamp = new Date().toISOString().slice(0, 10);

  return (
    <div className="opt-page" data-testid="journal">
      <header className="opt-page__head">
        <h1 className="lk-h1">Override journal</h1>
        <div className="opt-row">
          <Button variant="secondary" onClick={() => download(`locked-journal-${stamp}.csv`, 'text/csv', toCsv(shown))} disabled={shown.length === 0} data-testid="export-csv">Export CSV</Button>
          <Button
            variant="secondary"
            onClick={() => void sendCommand({ t: 'data.export', v: 1 }).then((r) => r.ok && download(`locked-export-${stamp}.json`, 'application/json', JSON.stringify(r.data, null, 2)))}
            data-testid="export-json"
          >
            Export everything (JSON)
          </Button>
        </div>
      </header>
      <div className="opt-filters">
        <SegmentedControl label="Show" value={kind} options={[{ value: 'all', label: 'All' }, { value: 'override', label: 'Overrides' }, { value: 'edit', label: 'Weakened blocks' }]} onChange={setKind} />
        <Field label="Search">{({ id, describedBy, invalid }) => <TextInput id={id} describedBy={describedBy} invalid={invalid} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Site or reason" />}</Field>
      </div>
      {shown.length === 0 ? (
        <section className="opt-empty" data-testid="empty-journal">
          <p className="opt-empty__title">{logs.length === 0 ? 'The journal is empty.' : 'Nothing matches that filter.'}</p>
          <p className="lk-secondary">{logs.length === 0 ? 'Every override, and every time a block is weakened, is written here with the reason you gave.' : 'Clear the search or choose All.'}</p>
        </section>
      ) : (
        <table className="lk-table" data-testid="journal-table">
          <caption className="lk-sr">Override journal, newest first</caption>
          <thead>
            <tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Reason</th><th scope="col" className="lk-num">Minutes</th></tr>
          </thead>
          <tbody>
            {shown.map((l) => (
              <tr key={l.id} data-testid="journal-row" data-kind={l.kind ?? 'override'}>
                <td className="lk-mono">{fmtWhen(l.timestamp)}</td>
                <td>{l.kind === 'edit' ? 'Weakened a block' : `Override: ${l.domain}`}</td>
                <td>{l.kind === 'edit' ? l.reason : `${CATEGORY_LABEL[l.category]}${l.reason ? `: ${l.reason}` : ''}`}</td>
                <td className="lk-num">{l.kind === 'edit' ? '—' : l.durationMin}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
