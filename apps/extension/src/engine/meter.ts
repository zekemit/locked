import { evaluateUrl, urlInfo, type MeterEvent, type MeterTarget } from '@locked/core';
import type { Ctx } from './context.ts';
import { isOwnPage } from './gate.ts';
import { reconcileLocked } from './reconcile.ts';
import { stepMeter } from './meterStore.ts';
import { sweep } from './sweep.ts';

/** The tab the allowance clock should be running for: the focused window's active tab, else an audible tab, on a metered host. */
export async function resolveTarget(ctx: Ctx): Promise<MeterTarget | null> {
  const snap = ctx.mem.snapshot;
  if (!snap) return null;
  const { tabs, env } = ctx.ports;
  const classify = (tab: { id: number; url: string | undefined; audible: boolean }): MeterTarget | null => {
    if (!tab.url || isOwnPage(env.gateBase, tab.url)) return null;
    const d = evaluateUrl(snap.meterMatcher, tab.url);
    const info = urlInfo(tab.url);
    if (d.action !== 'block' || !info) return null;
    return { tabId: tab.id, domain: info.host, setIds: d.setIds, audible: tab.audible };
  };
  const focused = await tabs.focusedActive();
  if (focused) {
    const t = classify(focused);
    if (t) return t;
  }
  for (const tab of await tabs.query()) {
    if (!tab.audible) continue;
    const t = classify(tab);
    if (t) return { ...t, audible: true };
  }
  return null;
}

export type MeterTrigger = { readonly kind: 'target' } | { readonly kind: 'tick' } | { readonly kind: 'idle'; readonly state: 'active' | 'idle' | 'locked' };

/**
 * One metering step under the mutex: close the running slice, start the next, persist, then re-derive rules and alarms.
 * When the step exhausts an allowance, the reconcile turns its rules on and the sweep redirects the tabs already open on them.
 */
export async function meterStepLocked(ctx: Ctx, trigger: MeterTrigger): Promise<{ swept: number }> {
  const now = ctx.ports.env.now();
  const event: MeterEvent =
    trigger.kind === 'idle' ? { type: 'idle', now, state: trigger.state } : { type: 'target', now, target: await resolveTarget(ctx) };
  const step = await stepMeter(ctx, event);
  const report = await reconcileLocked(ctx, `meter.${trigger.kind}`);
  const exhausted = step.credits.length > 0 && report.changed;
  return { swept: exhausted || trigger.kind === 'tick' ? await sweep(ctx) : 0 };
}
