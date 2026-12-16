import { LockedError } from '@locked/core';
import type { Area, StoragePort } from './ports.ts';

/**
 * The only module that writes chrome.storage (I-STO-02). Reads are open to every context; writes work in the service worker only,
 * so a UI page that tries to write fails loudly in development and in production alike.
 */
declare const ServiceWorkerGlobalScope: { new (): unknown } | undefined;

export function isServiceWorkerContext(): boolean {
  return typeof ServiceWorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof (ServiceWorkerGlobalScope as unknown as new () => unknown);
}

function assertWriter(): void {
  if (!isServiceWorkerContext()) throw new LockedError('INTERNAL', 'Only the service worker may write storage. Send a command instead.', 'SINGLE_WRITER');
}

const areaOf = (area: Area): chrome.storage.StorageArea => chrome.storage[area];

export function createStorageAdapter(options: { allowWriteOutsideWorker?: boolean } = {}): StoragePort {
  const guard = (): void => {
    if (!options.allowWriteOutsideWorker) assertWriter();
  };
  return {
    get: (area, keys) => areaOf(area).get(keys === null ? null : (keys as string | string[])),
    set: async (area, items) => {
      guard();
      await areaOf(area).set(items as Record<string, unknown>);
    },
    remove: async (area, keys) => {
      guard();
      if (keys.length > 0) await areaOf(area).remove(keys as string[]);
    },
  };
}

/** Read-only view for extension pages. It has no write methods at all. */
export function createPageReader(): Pick<StoragePort, 'get'> {
  return { get: (area, keys) => areaOf(area).get(keys === null ? null : (keys as string | string[])) };
}

export function onStorageChanged(listener: (changes: Record<string, chrome.storage.StorageChange>, area: Area) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' || area === 'sync' || area === 'session') listener(changes, area);
  });
}

/** Subscribes a page to storage changes and returns the unsubscribe. Pages use it to re-read, never to write. */
export function watchStorage(listener: (changes: Record<string, chrome.storage.StorageChange>, area: Area) => void): () => void {
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === 'local' || area === 'sync' || area === 'session') listener(changes, area);
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}
