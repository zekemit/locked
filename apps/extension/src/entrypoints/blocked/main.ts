import { sendCommand } from '../../adapters/bus.ts';
import { originalFromHash } from '../../engine/gate.ts';

/**
 * Slice 3 placeholder for the gate page (the designed gate arrives in S4/S5). It does the one thing the engine tests need:
 * read the original URL from the fragment (D2) and open the gate, which counts the attempt and starts the persisted cooling-off.
 */
const app = document.getElementById('app') as HTMLElement;
const original = originalFromHash(location.hash);
const line = (id: string, text: string): void => {
  const p = document.createElement('p');
  p.dataset.testid = id;
  p.textContent = text;
  app.append(p);
};

if (original === null) {
  line('gate-error', 'This page opens when a site is blocked.');
} else {
  line('original', original);
  void sendCommand<{ match: unknown; coolingEndsAt?: number; gateKey?: string; attemptNo?: number }>({ t: 'gate.open', v: 1, originalUrl: original }).then((res) => {
    if (!res.ok) return line('gate-error', res.error.message);
    const d = res.data;
    line('gate', JSON.stringify({ gateKey: d.gateKey, attemptNo: d.attemptNo, coolingEndsAt: d.coolingEndsAt }));
  });
}
