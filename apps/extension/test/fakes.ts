import { createIntlClock, type AlarmSpec, type DnrRule, type ExistingAlarm } from '@locked/core';
import type { Area, Ports, TabInfo } from '../src/adapters/ports.ts';
import type { SchemaSpec } from '../src/engine/context.ts';
import { createEngine, type Engine } from '../src/engine/index.ts';

export interface Fake {
  ports: Ports;
  engine: Engine;
  areas: Record<Area, Map<string, unknown>>;
  dnr: { rules: Map<number, DnrRule>; updates: number; failNext: boolean };
  alarms: Map<string, AlarmSpec>;
  tabs: TabInfo[];
  navigated: Array<{ tabId: number; url: string }>;
  clock: { now: number };
}

const clone = <T>(v: T): T => structuredClone(v);

/** An in-memory stand-in for every browser capability the engine uses. `shared` lets a second engine boot on the same "profile". */
export function makeFake(shared?: Pick<Fake, 'areas' | 'clock'>, tz = 'UTC', schema?: SchemaSpec): Fake {
  const areas = shared?.areas ?? { local: new Map(), sync: new Map(), session: new Map() };
  const clock = shared?.clock ?? { now: Date.UTC(2026, 11, 16, 12, 0, 0) };
  const dnr = { rules: new Map<number, DnrRule>(), updates: 0, failNext: false };
  const alarms = new Map<string, AlarmSpec>();
  const tabs: TabInfo[] = [];
  const navigated: Array<{ tabId: number; url: string }> = [];
  const ports: Ports = {
    storage: {
      get: async (area, keys) => {
        const m = areas[area];
        if (keys === null) return Object.fromEntries([...m].map(([k, v]) => [k, clone(v)]));
        const list = typeof keys === 'string' ? [keys] : keys;
        return Object.fromEntries(list.filter((k) => m.has(k)).map((k) => [k, clone(m.get(k))]));
      },
      set: async (area, items) => { for (const [k, v] of Object.entries(items)) areas[area].set(k, clone(v)); },
      remove: async (area, keys) => { for (const k of keys) areas[area].delete(k); },
    },
    dnr: {
      getDynamicRules: async () => [...dnr.rules.values()].map((r) => ({ id: r.id })),
      update: async (c) => {
        if (dnr.failNext) { dnr.failNext = false; throw new Error('update rejected'); }
        dnr.updates += 1;
        for (const id of c.removeRuleIds) dnr.rules.delete(id);
        for (const r of c.addRules) dnr.rules.set(r.id, r);
      },
      isRegexSupported: async () => ({ isSupported: true }),
    },
    alarms: {
      getAll: async (): Promise<readonly ExistingAlarm[]> => [...alarms.values()].map((a) => ({ name: a.name, scheduledTime: a.when ?? clock.now + 60_000, ...(a.periodInMinutes !== undefined ? { periodInMinutes: a.periodInMinutes } : {}) })),
      create: async (spec) => { alarms.set(spec.name, spec); return { ok: true } as const; },
      clear: async (name) => alarms.delete(name),
    },
    tabs: {
      query: async () => tabs,
      focusedActive: async () => tabs.find((t) => t.active) ?? null,
      navigate: async (tabId, url) => { navigated.push({ tabId, url }); const t = tabs.find((x) => x.id === tabId); if (t) (t as { url: string | undefined }).url = url; },
      get: async (id) => tabs.find((t) => t.id === id) ?? null,
    },
    env: {
      now: () => clock.now,
      clock: () => createIntlClock(tz),
      gateBase: 'chrome-extension://fakeextensionid',
      version: '0.0.0-test',
      randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    },
    idle: { setDetectionInterval: () => undefined },
  };
  return { ports, engine: createEngine(ports, schema), areas, dnr, alarms, tabs, navigated, clock };
}

export const SENDER = { tabId: 1, incognito: false } as const;
export const SET = { name: 'S', mode: 'always', enabled: true, schedules: [], coolingOffSec: 0, requireOverrideReason: false, minReasonLength: 0, maxOverrideDurationMin: 15 } as const;

export const tab = (id: number, url: string, over: Partial<TabInfo> = {}): TabInfo => ({ id, windowId: 1, url, pendingUrl: undefined, incognito: false, active: false, audible: false, ...over });
