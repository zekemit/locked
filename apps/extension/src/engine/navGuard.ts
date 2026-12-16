import { evaluateUrl } from '@locked/core';
import type { Ctx } from './context.ts';
import { gateUrl, isOwnPage } from './gate.ts';
import { ready } from './reconcile.ts';

/**
 * Layer 2 for one navigation: history.pushState, fragment changes, bfcache restores and page-service-worker responses never reach
 * declarativeNetRequest, so the service worker decides from the URL itself (architecture.md 4.2).
 */
export async function onNavigation(ctx: Ctx, tabId: number, url: string): Promise<'redirected' | 'allowed'> {
  await ready(ctx);
  const snap = ctx.mem.snapshot;
  if (!snap) return 'allowed';
  const { env, tabs } = ctx.ports;
  if (isOwnPage(env.gateBase, url)) return 'allowed';
  const d = evaluateUrl(snap.matcher, url, { overrides: snap.overrides, now: env.now() });
  if (d.action !== 'block') return 'allowed';
  try {
    await tabs.navigate(tabId, gateUrl(env.gateBase, url));
    return 'redirected';
  } catch {
    return 'allowed';
  }
}
