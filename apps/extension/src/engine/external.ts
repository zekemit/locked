import {
  addDays,
  DailyStatsSchema,
  emptyStats,
  externalSummary,
  getPreset,
  K,
  parseExternal,
  PROTOCOL_VERSION,
  rollup,
  PrefsSchema,
  DEFAULT_PREFS,
  parseStored,
  type DashboardRoute,
  type ErrorCode,
} from '@locked/core';
import type { Ctx } from './context.ts';

/** The one origin the hub is served from. The manifest's `externally_connectable` is the first gate; this check is the second (E17). */
export const HUB_ORIGIN = 'https://locked.innocloud.net';
export const RATE_LIMIT = { max: 20, windowMs: 60_000 } as const;
export const OPEN_DASHBOARD_GAP_MS = 10_000;

export interface ExternalSender {
  readonly origin?: string | undefined;
  readonly frameId?: number | undefined;
}

/** What the engine may ask the browser to do for the hub. Implemented by the chrome adapter; faked in tests. */
export interface ExternalHost {
  incognitoAllowed(): Promise<boolean>;
  openDashboard(route: DashboardRoute): Promise<void>;
  /** Opens the in-extension confirmation for a bundled preset. Nothing is created by this call. */
  openProposal(presetId: string): Promise<void>;
}

export type ExternalResponse =
  | ({ readonly ok: true; readonly protocol: 1 } & Record<string, unknown>)
  | { readonly ok: false; readonly protocol: 1; readonly error: { readonly code: ErrorCode; readonly message: string } };

const no = (code: ErrorCode, message: string): ExternalResponse => ({ ok: false, protocol: PROTOCOL_VERSION, error: { code, message } });

interface RateRecord {
  stamps: number[];
  lastOpenAt: number;
}

/** Sliding window kept in session storage, so a service worker restart does not hand the hub a fresh allowance. */
async function takeToken(ctx: Ctx, now: number): Promise<{ allowed: boolean; rec: RateRecord }> {
  const raw = (await ctx.ports.storage.get('session', K.extRateLimit))[K.extRateLimit] as Partial<RateRecord> | undefined;
  const stamps = Array.isArray(raw?.stamps) ? raw.stamps.filter((t): t is number => typeof t === 'number' && now - t < RATE_LIMIT.windowMs && t <= now) : [];
  const rec: RateRecord = { stamps, lastOpenAt: typeof raw?.lastOpenAt === 'number' ? raw.lastOpenAt : 0 };
  if (rec.stamps.length >= RATE_LIMIT.max) return { allowed: false, rec };
  rec.stamps.push(now);
  return { allowed: true, rec };
}

const ROUTE_OK: Record<DashboardRoute, true> = { overview: true, 'block-sets': true, journal: true, settings: true };

/**
 * `runtime.onMessageExternal`, as a pure function of storage and an injected host.
 * Order matters: origin and frame first (before anything is parsed), then the rate limit, then size and shape.
 * A compromised hub can read aggregate counts, open the dashboard and propose a bundled preset; it can never change a rule (D10).
 */
export async function handleExternal(ctx: Ctx, raw: unknown, sender: ExternalSender, host: ExternalHost): Promise<ExternalResponse> {
  if (sender.origin !== HUB_ORIGIN || sender.frameId !== 0) return no('FORBIDDEN', 'This page is not allowed to talk to Locked.');
  return ctx.mutex.run(async () => {
    const now = ctx.ports.env.now();
    const { allowed, rec } = await takeToken(ctx, now);
    await ctx.ports.storage.set('session', { [K.extRateLimit]: rec });
    if (!allowed) return no('RATE_LIMITED', 'Too many requests. Wait a minute and try again.');

    const parsed = parseExternal(raw);
    if (!parsed.ok) return no('INVALID_INPUT', parsed.error.reason);
    const msg = parsed.value;

    switch (msg.type) {
      case 'PING_EXTENSION':
        return { ok: true, protocol: PROTOCOL_VERSION, version: ctx.ports.env.version, incognitoAllowed: await host.incognitoAllowed() };
      case 'GET_ANALYTICS_SUMMARY': {
        const days = msg.range === '7d' ? 7 : 30;
        const today = ctx.ports.env.clock().parts(now).dateKey;
        const keys = Array.from({ length: days }, (_, i) => addDays(today, -i));
        const stored = await ctx.ports.storage.get('local', [...keys.map((d) => K.stats(d)), K.cfgPrefs]);
        const byDate = Object.fromEntries(keys.map((d) => [d, parseStored(K.stats(d), stored[K.stats(d)], DailyStatsSchema, emptyStats(d), now).value]));
        const prefs = parseStored(K.cfgPrefs, stored[K.cfgPrefs], PrefsSchema, DEFAULT_PREFS, now).value;
        return { ok: true, ...externalSummary(rollup(byDate, today, days), prefs) };
      }
      case 'OPEN_EXTENSION_DASHBOARD': {
        if (now - rec.lastOpenAt < OPEN_DASHBOARD_GAP_MS) return no('RATE_LIMITED', 'The dashboard was just opened. Try again in a few seconds.');
        const route = msg.route ?? 'overview';
        if (!ROUTE_OK[route]) return no('INVALID_INPUT', 'Unknown dashboard page. Choose overview, block-sets, journal or settings.');
        rec.lastOpenAt = now;
        await ctx.ports.storage.set('session', { [K.extRateLimit]: rec });
        await host.openDashboard(route);
        return { ok: true, protocol: PROTOCOL_VERSION };
      }
      case 'PROPOSE_PRESET': {
        if (!getPreset(msg.presetId)) return no('INVALID_INPUT', 'That preset is not part of this version of Locked. Update Locked, or choose one of the listed presets.');
        await host.openProposal(msg.presetId);
        return { ok: true, protocol: PROTOCOL_VERSION, pending: true };
      }
    }
  });
}
