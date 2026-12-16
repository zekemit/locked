import { LockedError } from '../errors.ts';

/**
 * Alarm names are built only here (U-ALM-01). Chrome's hard limit is 1,024 bytes and throws from Chrome 150;
 * Locked's internal budget is 128 bytes, ASCII only, and never contains domains or reasons.
 */
export const ALARM_NAME_MAX_BYTES = 128;

export const ALARM_SCHED_TICK = 'sched:tick';
export const ALARM_SCHED_NEXT = 'sched:next';
export const ALARM_STATS_ROLLUP = 'stats:rollup';

const ID = /^[A-Za-z0-9_-]{12}$/;

export function utf8Bytes(s: string): number {
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

export function assertAlarmName(name: string): void {
  if (name.length === 0) throw new LockedError('INVALID_INPUT', 'Alarm name is empty.');
  const bytes = utf8Bytes(name);
  if (bytes > ALARM_NAME_MAX_BYTES) throw new LockedError('INVALID_INPUT', `Alarm name is ${bytes} bytes; the limit is ${ALARM_NAME_MAX_BYTES}.`);
  if (/[^\x20-\x7e]/.test(name)) throw new LockedError('INVALID_INPUT', 'Alarm names are ASCII only.');
}

function withId(prefix: 'ovr' | 'alw' | 'focus', id: string): string {
  if (!ID.test(id)) throw new LockedError('INVALID_INPUT', `Alarm id must be 12 characters of A-Z a-z 0-9 _ -.`);
  const name = `${prefix}:${id}`;
  assertAlarmName(name);
  return name;
}

export const ovrAlarm = (id: string): string => withId('ovr', id);
export const alwAlarm = (setId: string): string => withId('alw', setId);
export const focusAlarm = (setId: string): string => withId('focus', setId);

export type ParsedAlarm = { readonly kind: 'ovr' | 'alw' | 'focus'; readonly id: string } | { readonly kind: 'sched:tick' | 'sched:next' | 'stats:rollup' };

export function parseAlarmName(name: string): ParsedAlarm | null {
  if (name === ALARM_SCHED_TICK) return { kind: 'sched:tick' };
  if (name === ALARM_SCHED_NEXT) return { kind: 'sched:next' };
  if (name === ALARM_STATS_ROLLUP) return { kind: 'stats:rollup' };
  const m = /^(ovr|alw|focus):(.+)$/.exec(name);
  if (m && ID.test(m[2] as string)) return { kind: m[1] as 'ovr' | 'alw' | 'focus', id: m[2] as string };
  return null;
}
