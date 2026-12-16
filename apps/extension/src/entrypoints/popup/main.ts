import { K } from '@locked/core';
import { createPageReader, onStorageChanged } from '../../adapters/storageAdapter.ts';

/** Slice 3 placeholder popup: shows the degraded banner from storage (reads are reactive, the popup never writes). */
const app = document.getElementById('app') as HTMLElement;
const reader = createPageReader();

async function render(): Promise<void> {
  const got = await reader.get('local', K.engine.degraded);
  const degraded = got[K.engine.degraded] as { reason?: string; detail?: string } | undefined;
  app.replaceChildren();
  if (degraded) {
    const banner = document.createElement('p');
    banner.dataset.testid = 'degraded-banner';
    banner.setAttribute('role', 'status');
    banner.textContent = `Locked is running in a reduced mode (${degraded.reason ?? 'unknown'}). Blocking still works.`;
    app.append(banner);
  } else {
    const ok = document.createElement('p');
    ok.dataset.testid = 'engine-ok';
    ok.textContent = 'Locked is running.';
    app.append(ok);
  }
}

void render();
onStorageChanged((changes) => {
  if (K.engine.degraded in changes) void render();
});
