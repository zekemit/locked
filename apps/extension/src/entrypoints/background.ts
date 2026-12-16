import { defineBackground } from 'wxt/utils/define-background';
import { createChromePorts } from '../adapters/chromePorts.ts';
import { registerEvents } from '../adapters/events.ts';
import { installTestHooks } from '../adapters/testHooks.ts';
import { createEngine } from '../engine/index.ts';

export default defineBackground({
  type: 'module',
  main() {
    // Everything here is synchronous: listeners must exist during the first turn of the script (I-SW-05).
    const ports = createChromePorts();
    const engine = createEngine(ports);
    registerEvents(engine, ports.env.gateBase);
    if (__LOCKED_TEST__) installTestHooks(engine, ports);
  },
});
