import type { AlarmSpec, DnrRule, ExistingAlarm, LocalClock } from '@locked/core';

/**
 * Everything the engine may touch outside its own memory. `engine/**` imports no `chrome` global (lint-enforced),
 * so the whole engine runs against fakes in Vitest and against these adapters in the service worker.
 */
export type Area = 'local' | 'sync' | 'session';

export interface StoragePort {
  get(area: Area, keys: string | readonly string[] | null): Promise<Record<string, unknown>>;
  set(area: Area, items: Readonly<Record<string, unknown>>): Promise<void>;
  remove(area: Area, keys: readonly string[]): Promise<void>;
}

export interface DnrPort {
  getDynamicRules(): Promise<ReadonlyArray<{ readonly id: number }>>;
  /** One atomic call: Chrome applies all removals and additions or none. */
  update(change: { readonly removeRuleIds: readonly number[]; readonly addRules: readonly DnrRule[] }): Promise<void>;
  isRegexSupported(regex: string): Promise<{ readonly isSupported: boolean; readonly reason?: string }>;
}

export type AlarmResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export interface AlarmsPort {
  getAll(): Promise<readonly ExistingAlarm[]>;
  /** Never throws: Chrome 150+ rejects an over-long name with an `Error` (S-06), and one bad alarm must not take the worker down (I-ALM-03). */
  create(spec: AlarmSpec): Promise<AlarmResult>;
  clear(name: string): Promise<boolean>;
}

export interface TabInfo {
  readonly id: number;
  readonly windowId: number;
  readonly url: string | undefined;
  readonly pendingUrl: string | undefined;
  readonly incognito: boolean;
  readonly active: boolean;
  readonly audible: boolean;
}

export interface TabsPort {
  query(): Promise<readonly TabInfo[]>;
  /** The active tab of the focused window, or null when no browser window has focus. */
  focusedActive(): Promise<TabInfo | null>;
  /** Navigates the tab. Rejects when the tab is gone; resolves even if the page later cancels through beforeunload. */
  navigate(tabId: number, url: string): Promise<void>;
  get(tabId: number): Promise<TabInfo | null>;
}

export interface EnvPort {
  now(): number;
  /** Clock for the browser's current time zone (re-read on every use, so travel and DST changes are picked up). */
  clock(): LocalClock;
  /** `chrome-extension://<id>`, injected by the adapter and never hardcoded (U-DNR gateBase). */
  gateBase: string;
  version: string;
  randomBytes(n: number): Uint8Array;
}

export interface IdlePort {
  setDetectionInterval(seconds: number): void;
}

export interface Ports {
  readonly storage: StoragePort;
  readonly dnr: DnrPort;
  readonly alarms: AlarmsPort;
  readonly tabs: TabsPort;
  readonly env: EnvPort;
  readonly idle: IdlePort;
}
