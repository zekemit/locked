import { assertAlarmName, type AlarmSpec, type ExistingAlarm } from '@locked/core';
import type { AlarmResult, AlarmsPort } from './ports.ts';

/**
 * The only module that creates or clears alarms. Names come from `alarmName()` helpers in core (ASCII, <= 128 bytes, no user data);
 * Chrome's own limit is 1,024 bytes and, from Chrome 150, an over-long name rejects the promise with an `Error` (S-06).
 * Every failure is returned, never thrown, so one bad alarm cannot take the service worker down (I-ALM-03).
 */
export function createAlarmsAdapter(options: { skipNameCheck?: boolean } = {}): AlarmsPort {
  return {
    async getAll(): Promise<readonly ExistingAlarm[]> {
      return (await chrome.alarms.getAll()).map((a) => ({ name: a.name, scheduledTime: a.scheduledTime, ...(a.periodInMinutes !== undefined ? { periodInMinutes: a.periodInMinutes } : {}) }));
    },
    async create(spec: AlarmSpec): Promise<AlarmResult> {
      try {
        if (!options.skipNameCheck) assertAlarmName(spec.name);
        const info = { ...(spec.when !== undefined ? { when: spec.when } : {}), ...(spec.periodInMinutes !== undefined ? { periodInMinutes: spec.periodInMinutes } : {}) };
        try {
          await chrome.alarms.create(spec.name, { ...info, persistAcrossSessions: true } as chrome.alarms.AlarmCreateInfo);
        } catch (e) {
          // Older Chrome (minimum is 128) does not know persistAcrossSessions: retry without it.
          if (!/persistAcrossSessions/i.test(String((e as Error)?.message))) throw e;
          await chrome.alarms.create(spec.name, info);
        }
        return { ok: true };
      } catch (e) {
        const error = String((e as Error)?.message ?? e).slice(0, 200);
        console.warn('[locked] alarm not created:', error);
        return { ok: false, error };
      }
    },
    async clear(name: string): Promise<boolean> {
      return chrome.alarms.clear(name);
    },
  };
}
