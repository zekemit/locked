import type { Engine, ExternalHost } from '../engine/index.ts';

const WEB: chrome.webNavigation.WebNavigationEventFilter = { url: [{ schemes: ['http', 'https'] }] };

/** Runs a handler without ever letting a rejection escape: an event listener that throws would be reported as an uncaught error. */
const safely = (label: string, job: Promise<unknown>): void => {
  job.catch((e: unknown) => console.error(`[locked] ${label} failed`, e));
};

/**
 * Every Chrome event listener is registered here, synchronously, at the top level of the service worker (I-SW-05).
 * Chrome wakes a stopped worker for the event only if the listener existed during the first turn of the script, so nothing
 * in this function may await, and background.ts calls it before doing anything else.
 */
const DASH_HASH = { overview: 'overview', 'block-sets': 'sets', journal: 'journal', settings: 'settings' } as const;

/** What the hub is allowed to make the browser do. Each method only opens an extension page; none changes a rule. */
const externalHost: ExternalHost = {
  incognitoAllowed: () => chrome.extension.isAllowedIncognitoAccess(),
  openDashboard: async (route) => void (await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#/${DASH_HASH[route]}`) })),
  openProposal: async (presetId) => void (await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#/propose/${presetId}`) })),
};

export function registerEvents(engine: Engine, gateBase: string): void {
  chrome.runtime.onInstalled.addListener((d) => safely('install', engine.startup(`installed:${d.reason}`)));
  chrome.runtime.onStartup.addListener(() => safely('startup', engine.startup('startup')));

  chrome.alarms.onAlarm.addListener((alarm) => safely('alarm', engine.alarm(alarm.name)));

  const nav = (d: { frameId: number; tabId: number; url: string }): void => {
    if (d.frameId === 0) safely('navigation', engine.navigation(d.tabId, d.url));
  };
  chrome.webNavigation.onHistoryStateUpdated.addListener(nav, WEB);
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(nav, WEB);
  chrome.webNavigation.onCommitted.addListener(nav, WEB);

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url !== undefined) safely('tab url', engine.navigation(tabId, change.url).then(() => engine.tabActivity()));
    else if (change.audible !== undefined || (change.status === 'complete' && tab.active)) safely('tab activity', engine.tabActivity());
  });
  chrome.tabs.onActivated.addListener(() => safely('tab activated', engine.tabActivity()));
  chrome.windows.onFocusChanged.addListener(() => safely('window focus', engine.tabActivity()));
  chrome.tabs.onRemoved.addListener((tabId) => safely('tab removed', engine.tabClosed(tabId)));
  chrome.idle.onStateChanged.addListener((state) => safely('idle', engine.idle(state)));

  // The hub: the one external sender. Origin, frame, size, shape and rate are all checked in the engine, before anything else.
  chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
    engine
      .external(message, { origin: sender.origin, frameId: sender.frameId }, externalHost)
      .then(sendResponse, () => sendResponse({ ok: false, protocol: 1, error: { code: 'INTERNAL', message: 'Something went wrong.' } }));
    return true;
  });

  // Internal command bus: extension pages only (there are no content scripts), never another extension or web page.
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const fromOurPage = sender.id === chrome.runtime.id && typeof sender.url === 'string' && (sender.url === gateBase || sender.url.startsWith(`${gateBase}/`));
    if (!fromOurPage) return false;
    engine
      .command(message, { tabId: sender.tab?.id ?? null, incognito: sender.tab?.incognito === true })
      .then(sendResponse, () => sendResponse({ ok: false, error: { code: 'INTERNAL', message: 'Something went wrong.' } }));
    return true;
  });
}
