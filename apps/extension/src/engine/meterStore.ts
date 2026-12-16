import {
  initialMeter,
  K,
  MAX_SLICE_SEC,
  MeterCkptSchema,
  MeterStateSchema,
  parseStored,
  reduceMeter,
  type Credit,
  type MeterEvent,
  type MeterState,
} from '@locked/core';
import type { Ctx } from './context.ts';
import { applyCreditsToStats } from './stats.ts';

export async function readMeterState(ctx: Ctx): Promise<MeterState> {
  const raw = (await ctx.ports.storage.get('session', K.meterCur))[K.meterCur];
  return parseStored(K.meterCur, raw, MeterStateSchema, initialMeter(), ctx.ports.env.now()).value;
}

/**
 * Applies one event to the persisted meter (caller holds the mutex). Credits go to stats, the live state goes to
 * session storage and the crash checkpoint to local storage. Returns the credits for callers that care.
 */
export async function stepMeter(ctx: Ctx, event: MeterEvent): Promise<{ state: MeterState; credits: readonly Credit[]; tamper: boolean }> {
  const { storage, env } = ctx.ports;
  const clock = env.clock();
  const sessionRaw = (await storage.get('session', K.meterCur))[K.meterCur];
  let state: MeterState;
  const credits: Credit[] = [];
  if (sessionRaw === undefined) {
    // New browser session: nothing in memory, so recover at most one capped slice from the crash checkpoint.
    state = initialMeter();
    const ckptRaw = (await storage.get('local', K.meterCkpt))[K.meterCkpt];
    const ckpt = parseStored(K.meterCkpt, ckptRaw, MeterCkptSchema.nullable(), null, event.now).value;
    if (ckpt) {
      const end = Math.min(ckpt.ckptAt, ckpt.startedAt + MAX_SLICE_SEC * 1000);
      if (end > ckpt.startedAt) {
        const resumed = reduceMeter({ target: { tabId: ckpt.tabId, domain: ckpt.domain, setIds: ckpt.setIds, audible: ckpt.audible }, idle: 'active', startedAt: ckpt.startedAt }, { type: 'tick', now: end }, clock);
        credits.push(...resumed.credits);
      }
    }
  } else {
    state = parseStored(K.meterCur, sessionRaw, MeterStateSchema, initialMeter(), event.now).value;
  }

  const step = reduceMeter(state, event, clock);
  credits.push(...step.credits);
  if (credits.length > 0) await applyCreditsToStats(ctx, credits);

  await storage.set('session', { [K.meterCur]: step.state });
  const t = step.state.target;
  if (step.state.startedAt !== null && t) {
    await storage.set('local', { [K.meterCkpt]: { tabId: t.tabId, domain: t.domain, setIds: [...t.setIds], audible: t.audible, startedAt: step.state.startedAt, ckptAt: event.now } });
  } else {
    await storage.remove('local', [K.meterCkpt]);
  }
  return { state: step.state, credits, tamper: step.tamper };
}
