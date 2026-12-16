import { fail, ok, type Result } from '../errors.ts';

/** Bump together with a new entry in MIGRATIONS. Stored data from a newer build is never rewritten (read-only safe mode). */
export const CURRENT_SCHEMA_VERSION = 1;

/** `MIGRATIONS[n]` upgrades stored data from version n to n + 1. Pure functions only. */
export type Migration = (data: unknown) => unknown;
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export type MigrationPlan =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'current' }
  | { readonly kind: 'migrate'; readonly from: number; readonly to: number }
  | { readonly kind: 'read_only'; readonly stored: number }
  | { readonly kind: 'invalid' };

export function planMigration(stored: unknown): MigrationPlan {
  if (stored === undefined) return { kind: 'fresh' };
  if (typeof stored !== 'number' || !Number.isInteger(stored) || stored < 0) return { kind: 'invalid' };
  if (stored === CURRENT_SCHEMA_VERSION) return { kind: 'current' };
  if (stored > CURRENT_SCHEMA_VERSION) return { kind: 'read_only', stored };
  return { kind: 'migrate', from: stored, to: CURRENT_SCHEMA_VERSION };
}

export function migrate(data: unknown, from: number, to: number, steps: Readonly<Record<number, Migration>> = MIGRATIONS): Result<unknown> {
  let value = data;
  for (let v = from; v < to; v++) {
    const step = steps[v];
    if (!step) return fail('INTERNAL', `No migration from version ${v} to ${v + 1}.`);
    try {
      value = step(value);
    } catch (e) {
      return fail('INTERNAL', `Migration from version ${v} failed: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
  }
  return ok(value);
}
