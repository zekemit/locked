import type { Page } from 'playwright-core';
import { launchExt, until, type Ext, type LaunchOptions } from '../harness/ext.ts';
import { startSites, type Sites } from '../harness/sites.ts';

export interface Env { ext: Ext; sites: Sites }

/** One Chrome profile and one local site server per test. Always cleaned up. */
export async function withEnv<T>(fn: (env: Env) => Promise<T>, opts: LaunchOptions = {}): Promise<T> {
  const sites = await startSites();
  const ext = await launchExt({ ...opts, secureOrigins: [...(opts.secureOrigins ?? []), ...['pwa.test'].map((h) => `http://${h}:${(sites as Sites).port}`)] });
  try {
    return await fn({ ext, sites });
  } finally {
    await ext.close().catch(() => undefined);
    await sites.close().catch(() => undefined);
  }
}

export const SET_DEFAULTS = {
  name: 'Test set',
  mode: 'always',
  enabled: true,
  schedules: [],
  coolingOffSec: 0,
  requireOverrideReason: false,
  minReasonLength: 0,
  maxOverrideDurationMin: 15,
} as const;

export async function mkSet(ext: Ext, over: Record<string, unknown> = {}): Promise<string> {
  const r = await ext.command<{ id: string }>({ t: 'set.upsert', v: 1, set: { ...SET_DEFAULTS, ...over } });
  if (!r.ok) throw new Error(`set.upsert failed: ${JSON.stringify(r.error)}`);
  return (r.data as { id: string }).id;
}

export async function addRule(ext: Ext, setId: string, input: string, exactHost?: boolean): Promise<{ id: string; pattern: string }> {
  const r = await ext.command<{ rule: { id: string; pattern: string } }>({ t: 'rule.add', v: 1, setId, input, ...(exactHost === undefined ? {} : { exactHost }) });
  if (!r.ok) throw new Error(`rule.add ${input} failed: ${JSON.stringify(r.error)}`);
  return (r.data as { rule: { id: string; pattern: string } }).rule;
}

/** An always-on set with zero cooling-off and the given hosts. */
export async function blockHosts(ext: Ext, hosts: string[], setOver: Record<string, unknown> = {}): Promise<string> {
  const setId = await mkSet(ext, setOver);
  for (const h of hosts) await addRule(ext, setId, h);
  return setId;
}

export const snapshot = async (ext: Ext): Promise<any> => (await ext.command({ t: 'state.snapshot', v: 1 })).data;

/** URLs of every tab as the service worker sees them (includes incognito and windows Playwright does not track). */
export const tabUrls = (ext: Ext): Promise<Array<{ id: number; url: string | undefined; incognito: boolean; windowId: number }>> =>
  ext.evalSw(async () => (await chrome.tabs.query({})).map((t) => ({ id: t.id as number, url: t.url, incognito: t.incognito, windowId: t.windowId })));

export const gateRe = (ext: Ext): RegExp => new RegExp(`^${ext.base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/blocked\\.html#`);

/** Reads the gate record the stub gate page printed after it called `gate.open`. */
export async function gateData(page: Page): Promise<{ gateKey: string; attemptNo: number; coolingEndsAt: number }> {
  const text = await until(() => page.locator('[data-testid=gate]').textContent({ timeout: 500 }).catch(() => null), { label: 'gate.open result' });
  return JSON.parse(text);
}

export const alarmNames = (ext: Ext): Promise<string[]> => ext.evalSw(async () => (await chrome.alarms.getAll()).map((a) => a.name).sort());
export const dnrIds = (ext: Ext): Promise<number[]> => ext.evalSw(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).sort((a, b) => a - b));
export const localGet = (ext: Ext, keys: string | string[] | null): Promise<Record<string, any>> => ext.evalSw(async (k) => chrome.storage.local.get(k as never), keys);

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
export const rid = (n: number): string => Array.from({ length: 12 }, (_, i) => ID_ALPHABET[(n * 31 + i * 7 + n * i) % 64]).join('');

/**
 * Writes rules straight into storage from inside the worker (a bulk fixture) and reconciles once.
 * Commands would reconcile after each of thousands of rules; the compile path under test is identical.
 */
export async function seedRules(ext: Ext, setId: string, hosts: string[]): Promise<void> {
  const rules = hosts.map((h, i) => ({ id: `r${String(i).padStart(11, '0')}`, setId, pattern: h, matchType: 'domain', includeSubdomains: true, enabled: true, createdAt: 1 }));
  await ext.evalSw(
    async (a: { key: string; rules: unknown[] }) => {
      const t = (globalThis as any).__lockedTest;
      await t.ports.storage.set('local', { [a.key]: a.rules });
      await t.engine.reconcile('seed');
    },
    { key: `cfg:rules:${setId}`, rules },
  );
}
