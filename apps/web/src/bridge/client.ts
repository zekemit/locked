import type { ExternalSummary } from '@locked/core';

/** Baked in at build time. Production builds fail without it (C-BRG-03), so an empty string only ever appears in dev. */
export const EXTENSION_ID: string = import.meta.env.VITE_EXTENSION_ID ?? '';
export const PROTOCOL = 1;
const TIMEOUT_MS = 4000;

export type Request =
  | { type: 'PING_EXTENSION'; protocol: 1 }
  | { type: 'GET_ANALYTICS_SUMMARY'; protocol: 1; range: '7d' | '30d' }
  | { type: 'OPEN_EXTENSION_DASHBOARD'; protocol: 1; route?: 'overview' | 'block-sets' | 'journal' | 'settings' }
  | { type: 'PROPOSE_PRESET'; protocol: 1; presetId: string };

export interface PingData {
  version: string;
  protocol: number;
  incognitoAllowed: boolean;
}

export type Reply<T> = { kind: 'ok'; data: T } | { kind: 'error'; code: string; message: string } | { kind: 'unreachable' };

interface Wire {
  ok?: unknown;
  error?: { code?: unknown; message?: unknown };
  [key: string]: unknown;
}

/** True when this browser can reach an extension from a web page at all (Chromium, with some extension allowing this origin). */
export function canMessage(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function';
}

/** One message to the extension. Never throws: a missing extension, a closed channel and a slow worker all become typed replies. */
export function send<T>(req: Request): Promise<Reply<T>> {
  return new Promise((resolve) => {
    if (!canMessage() || EXTENSION_ID === '') return resolve({ kind: 'unreachable' });
    const timer = setTimeout(() => resolve({ kind: 'unreachable' }), TIMEOUT_MS);
    try {
      chrome.runtime.sendMessage(EXTENSION_ID, req, (res: unknown) => {
        clearTimeout(timer);
        // Reading lastError is what stops Chrome from logging "Unchecked runtime.lastError".
        if (chrome.runtime.lastError || res === undefined || res === null || typeof res !== 'object') return resolve({ kind: 'unreachable' });
        const w = res as Wire;
        if (w.ok === true) return resolve({ kind: 'ok', data: w as unknown as T });
        const code = typeof w.error?.code === 'string' ? w.error.code : 'INTERNAL';
        const message = typeof w.error?.message === 'string' ? w.error.message : 'Locked could not answer.';
        resolve({ kind: 'error', code, message });
      });
    } catch {
      clearTimeout(timer);
      resolve({ kind: 'unreachable' });
    }
  });
}

export const ping = (): Promise<Reply<PingData>> => send<PingData>({ type: 'PING_EXTENSION', protocol: PROTOCOL });
export const getSummary = (range: '7d' | '30d'): Promise<Reply<ExternalSummary>> => send<ExternalSummary>({ type: 'GET_ANALYTICS_SUMMARY', protocol: PROTOCOL, range });
export const proposePreset = (presetId: string): Promise<Reply<{ pending: boolean }>> => send({ type: 'PROPOSE_PRESET', protocol: PROTOCOL, presetId });
export const openDashboard = (route?: 'overview' | 'block-sets' | 'journal' | 'settings'): Promise<Reply<unknown>> => send({ type: 'OPEN_EXTENSION_DASHBOARD', protocol: PROTOCOL, ...(route ? { route } : {}) });
