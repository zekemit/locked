import type { Ports } from '../adapters/ports.ts';
import { handleCommand, type Sender } from './commands.ts';
import { createCtx, type Ctx } from './context.ts';
import { onAlarm, onIdleState, onStartup, onTabActivity, onTabClosed } from './handlers.ts';
import { onNavigation } from './navGuard.ts';
import { ready, reconcileLocked, type ReconcileReport } from './reconcile.ts';
import { sweep } from './sweep.ts';
import { mirrorToSync } from './syncMirror.ts';
import type { SyncStatus } from '@locked/core';

/** The engine as the service worker sees it. Built once per worker lifetime from ports; all state it holds is rebuilt from storage. */
export interface Engine {
  readonly ctx: Ctx;
  ready(): Promise<void>;
  command(raw: unknown, sender: Sender): ReturnType<typeof handleCommand>;
  navigation(tabId: number, url: string): ReturnType<typeof onNavigation>;
  alarm(name: string): Promise<void>;
  idle(state: 'active' | 'idle' | 'locked'): Promise<void>;
  tabActivity(): Promise<void>;
  tabClosed(tabId: number): Promise<void>;
  startup(reason: string): Promise<void>;
  /** Runs a reconcile under the mutex (used by tests and the dev console). */
  reconcile(reason: string): Promise<ReconcileReport>;
  sweep(): Promise<number>;
  /** Pushes local settings to sync now (tests and the dev console); the regular path is the one-minute tick and every command. */
  mirror(force?: boolean): Promise<SyncStatus>;
}

export function createEngine(ports: Ports): Engine {
  const ctx = createCtx(ports);
  return {
    ctx,
    ready: () => ready(ctx),
    command: (raw, sender) => handleCommand(ctx, raw, sender),
    navigation: (tabId, url) => onNavigation(ctx, tabId, url),
    alarm: (name) => onAlarm(ctx, name),
    idle: (state) => onIdleState(ctx, state),
    tabActivity: () => onTabActivity(ctx),
    tabClosed: (tabId) => onTabClosed(ctx, tabId),
    startup: (reason) => onStartup(ctx, reason),
    reconcile: (reason) => ctx.mutex.run(() => reconcileLocked(ctx, reason)),
    sweep: () => ctx.mutex.run(async () => sweep(ctx)),
    mirror: (force = false) => ctx.mutex.run(() => mirrorToSync(ctx, { force })),
  };
}

export type { Sender };
