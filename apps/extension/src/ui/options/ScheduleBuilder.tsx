import type { BlockSet } from '@locked/core';
import { Button } from '@locked/ui';

type Windows = BlockSet['schedules'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const toTime = (m: number): string => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromTime = (v: string): number => {
  const [h, m] = v.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export const DEFAULT_WINDOW: Windows[number] = { days: [1, 2, 3, 4, 5], startMinute: 9 * 60, endMinute: 17 * 60 };

/** Weekly windows. Weekday chips are buttons with aria-pressed, so state is never colour alone. */
export function ScheduleBuilder({ value, onChange, disabled }: { value: Windows; onChange: (v: Windows) => void; disabled?: boolean }) {
  const set = (i: number, patch: Partial<Windows[number]>): void => onChange(value.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  return (
    <div className="opt-stack" data-testid="schedule-builder">
      {value.length === 0 && <p className="lk-secondary">No windows yet. Add one, for example weekdays 09:00 to 17:00.</p>}
      {value.map((w, i) => (
        <fieldset key={i} className="opt-window" disabled={disabled}>
          <legend className="lk-sr">Window {i + 1}</legend>
          <div className="lk-chips" role="group" aria-label={`Days for window ${i + 1}`}>
            {DAYS.map((name, d) => {
              const on = w.days.includes(d as 0 | 1 | 2 | 3 | 4 | 5 | 6);
              return (
                <button key={name} type="button" className="lk-chip" aria-pressed={on} onClick={() => set(i, { days: (on ? w.days.filter((x) => x !== d) : [...w.days, d].sort()) as Windows[number]['days'] })}>
                  {name}
                </button>
              );
            })}
          </div>
          <div className="opt-window__times">
            <label className="lk-label">
              From <input className="lk-input lk-mono" type="time" value={toTime(w.startMinute)} onChange={(e) => set(i, { startMinute: fromTime(e.target.value) })} />
            </label>
            <label className="lk-label">
              To <input className="lk-input lk-mono" type="time" value={toTime(w.endMinute === 1440 ? 1439 : w.endMinute)} onChange={(e) => set(i, { endMinute: fromTime(e.target.value) })} />
            </label>
            <Button variant="text" onClick={() => onChange(value.filter((_, j) => j !== i))}>Remove</Button>
          </div>
        </fieldset>
      ))}
      <div>
        <Button variant="secondary" onClick={() => onChange([...value, DEFAULT_WINDOW])} disabled={disabled || value.length >= 32}>Add window</Button>
      </div>
    </div>
  );
}
