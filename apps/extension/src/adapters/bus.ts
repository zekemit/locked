import type { Command, Response } from '@locked/core';

/** Extension pages talk to the service worker only through this: one validated command in, one response out (architecture.md section 8). */
export async function sendCommand<T = unknown>(command: Command): Promise<Response<T>> {
  try {
    return (await chrome.runtime.sendMessage(command)) as Response<T>;
  } catch {
    return { ok: false, error: { code: 'INTERNAL', message: 'Locked could not reach its background worker. Try again in a moment.' } };
  }
}
