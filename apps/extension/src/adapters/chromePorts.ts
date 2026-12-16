import { createIntlClock, type DnrRule, type LocalClock } from '@locked/core';
import { createAlarmsAdapter } from './alarmsAdapter.ts';
import type { DnrPort, EnvPort, IdlePort, Ports, TabInfo, TabsPort } from './ports.ts';
import { createStorageAdapter } from './storageAdapter.ts';
import { testState } from './testState.ts';

const toInfo = (t: chrome.tabs.Tab): TabInfo | null =>
  t.id === undefined ? null : { id: t.id, windowId: t.windowId, url: t.url, pendingUrl: t.pendingUrl, incognito: t.incognito, active: t.active, audible: t.audible === true };

function dnrPort(): DnrPort {
  return {
    async getDynamicRules() {
      return chrome.declarativeNetRequest.getDynamicRules();
    },
    async update(change) {
      const addRules = [...change.addRules] as unknown as chrome.declarativeNetRequest.Rule[];
      // Test builds can poison one update to prove a failed update leaves the previous ruleset intact (I-DNR-05).
      if (__LOCKED_TEST__ && testState.poisonDnr) addRules.push({ id: 10_999, priority: 1, action: { type: 'block' }, condition: { regexFilter: '(' } } as unknown as chrome.declarativeNetRequest.Rule);
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [...change.removeRuleIds], addRules });
    },
    async isRegexSupported(regex) {
      const r = await chrome.declarativeNetRequest.isRegexSupported({ regex, isCaseSensitive: false, requireCapturing: false });
      return r.reason === undefined ? { isSupported: r.isSupported } : { isSupported: r.isSupported, reason: r.reason };
    },
  };
}

function tabsPort(): TabsPort {
  return {
    async query() {
      return (await chrome.tabs.query({})).map(toInfo).filter((t): t is TabInfo => t !== null);
    },
    async focusedActive() {
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal', 'popup'] }).catch(() => null);
      if (!win || !win.focused || win.id === undefined) return null;
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      return tab ? toInfo(tab) : null;
    },
    async navigate(tabId, url) {
      await chrome.tabs.update(tabId, { url });
    },
    async get(tabId) {
      return chrome.tabs.get(tabId).then(toInfo, () => null);
    },
  };
}

const clockCache = new Map<string, LocalClock>();

function envPort(): EnvPort {
  return {
    now: () => Date.now() + (__LOCKED_TEST__ ? testState.clockOffsetMs : 0),
    clock: () => {
      const zone = (__LOCKED_TEST__ ? testState.timeZone : null) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      let c = clockCache.get(zone);
      if (!c) {
        c = createIntlClock(zone);
        clockCache.set(zone, c);
      }
      return c;
    },
    // Never hardcoded: Chrome assigns the id, and the dev key only pins it (D13).
    gateBase: new URL(chrome.runtime.getURL('')).origin,
    version: chrome.runtime.getManifest().version,
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  };
}

const idlePort: IdlePort = { setDetectionInterval: (seconds) => chrome.idle.setDetectionInterval(seconds) };

export function createChromePorts(): Ports {
  return { storage: createStorageAdapter(), dnr: dnrPort(), alarms: createAlarmsAdapter(), tabs: tabsPort(), env: envPort(), idle: idlePort };
}

export type { DnrRule };
