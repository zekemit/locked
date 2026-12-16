import { chunkSync, contentHash, CURRENT_SCHEMA_VERSION, K, parseStored, SyncStatusSchema, type BlockRule, type SyncStatus } from '@locked/core';
import type { Ctx } from './context.ts';
import { loadState } from './state.ts';

/** Never write sync more often than this; a dirty mirror waits for the next one-minute tick. Keeps writes far under 120/min and 1,800/h. */
export const MIN_SYNC_WRITE_GAP_MS = 5_000;

const OFF: SyncStatus = { state: 'off', at: 0, lastWriteAt: 0, bytes: 0, items: 0, rev: 0, hash: '' };

export async function readSyncStatus(ctx: Ctx): Promise<SyncStatus> {
  const raw = (await ctx.ports.storage.get('local', K.engine.sync))[K.engine.sync];
  return parseStored(K.engine.sync, raw, SyncStatusSchema, OFF, ctx.ports.env.now()).value;
}

/**
 * Mirrors local settings to storage.sync (local is authoritative; sync is never a read path). Returns the resulting status.
 * Near the quota the mirror pauses: nothing more is written to sync, local keeps working, and the options page shows a warning.
 * Caller holds the mutex. Failures never throw.
 */
export async function mirrorToSync(ctx: Ctx, opts: { force?: boolean } = {}): Promise<SyncStatus> {
  const { storage, env } = ctx.ports;
  const prev = await readSyncStatus(ctx);
  try {
    const st = await loadState(ctx);
    if (st.readOnly) return prev;
    const now = env.now();
    const rulesBySet: Record<string, BlockRule[]> = {};
    for (const r of st.rules) (rulesBySet[r.setId] ??= []).push(r);
    // `rev` and `updatedAt` are excluded from the change hash so an unchanged config never rewrites.
    const probe = chunkSync({ version: CURRENT_SCHEMA_VERSION, rev: 0, updatedAt: 0, sets: st.sets, rulesBySet, prefs: st.prefs });
    if (!probe.ok) {
      const next: SyncStatus = { state: 'paused', reason: 'quota', message: probe.error.reason.slice(0, 300), at: now, lastWriteAt: prev.lastWriteAt, bytes: prev.bytes, items: prev.items, rev: prev.rev, hash: prev.hash };
      if (prev.state !== 'paused' || prev.reason !== 'quota' || prev.message !== next.message) await storage.set('local', { [K.engine.sync]: next });
      return next;
    }
    const hash = contentHash(JSON.stringify(probe.value.items));
    if (prev.state === 'ok' && prev.hash === hash && !opts.force) return prev;
    if (!opts.force && prev.lastWriteAt > 0 && now - prev.lastWriteAt < MIN_SYNC_WRITE_GAP_MS) return prev;

    const rev = prev.rev + 1;
    const real = chunkSync({ version: CURRENT_SCHEMA_VERSION, rev, updatedAt: now, sets: st.sets, rulesBySet, prefs: st.prefs });
    if (!real.ok) return prev;
    const existing = Object.keys(await storage.get('sync', null)).filter((k) => k.startsWith('s:'));
    const stale = existing.filter((k) => !(k in real.value.items));
    await storage.set('sync', real.value.items);
    if (stale.length > 0) await storage.remove('sync', stale);
    const next: SyncStatus = { state: 'ok', at: now, lastWriteAt: now, bytes: real.value.bytes, items: Object.keys(real.value.items).length, rev, hash };
    await storage.set('local', { [K.engine.sync]: next });
    return next;
  } catch (e) {
    const now = env.now();
    const message = String((e as Error)?.message ?? e).slice(0, 300);
    const quota = /quota|QUOTA_BYTES|MAX_ITEMS|MAX_WRITE/i.test(message);
    const next: SyncStatus = { ...prev, state: 'paused', reason: quota ? 'quota' : 'write_failed', message, at: now };
    await storage.set('local', { [K.engine.sync]: next }).catch(() => undefined);
    return next;
  }
}
