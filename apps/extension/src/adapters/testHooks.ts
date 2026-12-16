import type { Engine } from '../engine/index.ts';
import type { Ports } from './ports.ts';
import { createAlarmsAdapter } from './alarmsAdapter.ts';
import { testState } from './testState.ts';

/**
 * Test-only controls for the real-Chrome suite. Installed only when `__LOCKED_TEST__` is true (wxt build --mode test);
 * in production the bundler removes this module and every call to it.
 */
export function installTestHooks(engine: Engine, ports: Ports): void {
  (globalThis as Record<string, unknown>).__lockedTest = {
    engine,
    ports,
    advance: (ms: number) => {
      testState.clockOffsetMs += ms;
    },
    setOffset: (ms: number) => {
      testState.clockOffsetMs = ms;
    },
    setTimeZone: (zone: string | null) => {
      testState.timeZone = zone;
    },
    poisonDnr: (on: boolean) => {
      testState.poisonDnr = on;
    },
    now: () => ports.env.now(),
    idle: (state: 'active' | 'idle' | 'locked') => engine.idle(state),
    createAlarm: (name: string) => ports.alarms.create({ name, when: Date.now() + 60_000 }),
    /** Same adapter without the 128-byte name guard, so Chrome's own 1,024-byte rejection (S-06) reaches the adapter's catch. */
    createAlarmUnchecked: (name: string) => createAlarmsAdapter({ skipNameCheck: true }).create({ name, when: Date.now() + 60_000 }),
  };
}
