import { evaluateUrl } from '@locked/core';
import type { Ctx } from './context.ts';
import { gateUrl, isOwnPage } from './gate.ts';

const SWEEP_TIMEOUT_MS = 4000;

/**
 * Layer 2: redirect every open tab whose URL is blocked right now (architecture.md 4.3).
 * A page that cancels through `beforeunload` keeps its tab; the next `sched:tick` tries again, so it never stays unblocked longer than a tick.
 * Returns how many tabs were sent to the gate.
 */
export async function sweep(ctx: Ctx): Promise<number> {
  const snap = ctx.mem.snapshot;
  if (!snap) return 0;
  const { tabs, env } = ctx.ports;
  const now = env.now();
  let redirected = 0;
  const jobs: Promise<void>[] = [];
  for (const tab of await tabs.query()) {
    const url = tab.url ?? tab.pendingUrl;
    if (!url || isOwnPage(env.gateBase, url)) continue;
    const d = evaluateUrl(snap.matcher, url, { overrides: snap.overrides, now });
    if (d.action !== 'block') continue;
    jobs.push(
      tabs.navigate(tab.id, gateUrl(env.gateBase, url)).then(
        () => {
          redirected += 1;
        },
        () => undefined,
      ),
    );
  }
  await Promise.race([Promise.allSettled(jobs), new Promise((r) => setTimeout(r, SWEEP_TIMEOUT_MS))]);
  return redirected;
}
