import type { ActiveOverride, BlockRule, BlockSet, Degraded, Matcher, Prefs } from '@locked/core';
import type { Ports } from '../adapters/ports.ts';
import { Mutex } from './mutex.ts';

/** In-memory view built by the last reconcile. Disposable: the service worker rebuilds it from storage on every cold start. */
export interface Snapshot {
  readonly epoch: number;
  readonly matcher: Matcher;
  readonly overrides: readonly ActiveOverride[];
  readonly sets: readonly BlockSet[];
  readonly rules: readonly BlockRule[];
  readonly prefs: Prefs;
  readonly activeSetIds: readonly string[];
  readonly degraded: Degraded | null;
  readonly readOnly: boolean;
  /** Allowance sets with their rules, for metering. */
  readonly meterMatcher: Matcher;
}

export interface Memory {
  snapshot: Snapshot | null;
  readying: Promise<void> | null;
}

/** The stored-data schema this build writes, and how to reach it from older versions. Production uses core's; a test build can ship a newer one (I-UPD-01). */
export interface SchemaSpec {
  readonly current: number;
  readonly steps: Readonly<Record<number, (data: unknown) => unknown>>;
}

export interface Ctx {
  readonly ports: Ports;
  readonly schema: SchemaSpec | undefined;
  readonly mutex: Mutex;
  readonly mem: Memory;
}

export function createCtx(ports: Ports, schema?: SchemaSpec): Ctx {
  return { ports, schema, mutex: new Mutex(), mem: { snapshot: null, readying: null } };
}
