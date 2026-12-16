import type { BlockSet, ScheduleDay, TimeWindow } from '../src/types.ts';

export const T = (iso: string): number => Date.parse(iso);

export function mkSet(over: Partial<BlockSet> = {}): BlockSet {
  return {
    id: 'setAAAAAAAAA',
    name: 'Test set',
    mode: 'schedule',
    enabled: true,
    schedules: [],
    coolingOffSec: 10,
    requireOverrideReason: true,
    minReasonLength: 12,
    maxOverrideDurationMin: 15,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

export function win(days: ScheduleDay[], start: string, end: string): TimeWindow {
  const m = (s: string) => {
    const [h, mm] = s.split(':').map(Number) as [number, number];
    return h * 60 + mm;
  };
  return { days, startMinute: m(start), endMinute: m(end) };
}
