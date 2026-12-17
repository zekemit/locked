import { defineBackground } from 'wxt/utils/define-background';
import { createChromePorts } from '../adapters/chromePorts.ts';
import { registerEvents } from '../adapters/events.ts';
import { installTestHooks } from '../adapters/testHooks.ts';
import { MIGRATIONS } from '@locked/core';
import { createEngine } from '../engine/index.ts';

export default defineBackground({
  type: 'module',
  main() {
    // Everything here is synchronous: listeners must exist during the first turn of the script (I-SW-05).
    const ports = createChromePorts();
    const schema = __LOCKED_TEST__ && __LOCKED_TEST_SCHEMA__ > 0 ? { current: __LOCKED_TEST_SCHEMA__, steps: { ...MIGRATIONS, [__LOCKED_TEST_SCHEMA__ - 1]: (d: unknown) => d } } : undefined;
    const engine = createEngine(ports, schema);
    registerEvents(engine, ports.env.gateBase);
    if (__LOCKED_TEST__) installTestHooks(engine, ports);
  },
});
