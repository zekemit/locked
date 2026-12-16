import type { z } from 'zod';
import { K, QUARANTINE_KEY_RE } from './keys.ts';

export const QUARANTINE_MAX_BYTES = 64 * 1024;

export interface QuarantineRecord {
  readonly source: string;
  readonly at: number;
  readonly raw: string;
  readonly truncated: boolean;
  readonly issues: readonly string[];
}

export interface Quarantine {
  readonly key: string;
  readonly record: QuarantineRecord;
}

function stringify(raw: unknown): string {
  try {
    return JSON.stringify(raw) ?? 'undefined';
  } catch {
    return '[unserializable]';
  }
}

/** One slot only: the new record replaces every earlier one. */
export function quarantineRecord(existingKeys: readonly string[], ts: number, source: string, raw: string, issues: readonly string[] = []): { set: Quarantine; remove: string[] } {
  const truncated = raw.length > QUARANTINE_MAX_BYTES;
  return {
    set: { key: K.quarantine(ts), record: { source, at: ts, raw: truncated ? raw.slice(0, QUARANTINE_MAX_BYTES) : raw, truncated, issues: issues.slice(0, 5) } },
    remove: existingKeys.filter((k) => QUARANTINE_KEY_RE.test(k)).sort(),
  };
}

/**
 * Corrupt stored data never stops the engine: fall back to defaults and keep the bad blob for support.
 * `undefined` means "never written", which is normal on first run and is not corruption.
 */
export function parseStored<T>(source: string, raw: unknown, schema: z.ZodType<T>, defaults: T, now: number): { value: T; quarantine?: Quarantine } {
  if (raw === undefined) return { value: defaults };
  let parsed: ReturnType<typeof schema.safeParse>;
  try {
    parsed = schema.safeParse(raw);
  } catch {
    parsed = { success: false, error: { issues: [{ message: 'unreadable value' }] } } as unknown as ReturnType<typeof schema.safeParse>;
  }
  if (parsed.success) return { value: parsed.data };
  const issues = parsed.error.issues.map((i) => i.message);
  return { value: defaults, quarantine: quarantineRecord([], now, source, stringify(raw), issues).set };
}
