import { z } from 'zod';
import { ERROR_CODES, fail, ok, type ErrorCode, type Result } from './errors.ts';
import { BlockSetSchema, OverrideCategorySchema, PrefsSchema } from './schemas.ts';
import { utf8Bytes } from './alarms/names.ts';

export const PROTOCOL_VERSION = 1;
export const EXTERNAL_MAX_BYTES = 4096;

const protocol = z.literal(PROTOCOL_VERSION);
const id12 = z.string().regex(/^[A-Za-z0-9_-]{12}$/);
const presetId = z.string().regex(/^[a-z0-9-]{1,64}$/);
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// --- External (hub -> extension), architecture.md section 8 ----------------------------------------

export const DASHBOARD_ROUTES = ['overview', 'block-sets', 'journal', 'settings'] as const;
export type DashboardRoute = (typeof DASHBOARD_ROUTES)[number];

export const ExternalMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('PING_EXTENSION'), protocol }),
  z.strictObject({ type: z.literal('GET_ANALYTICS_SUMMARY'), protocol, range: z.enum(['7d', '30d']) }),
  z.strictObject({ type: z.literal('OPEN_EXTENSION_DASHBOARD'), protocol, route: z.enum(DASHBOARD_ROUTES).optional() }),
  z.strictObject({ type: z.literal('PROPOSE_PRESET'), protocol, presetId }),
]);
export type ExternalMessage = z.infer<typeof ExternalMessageSchema>;

/** Size check first (4 KB), then the strict union. Never throws. */
export function parseExternal(raw: unknown): Result<ExternalMessage> {
  let json: string | undefined;
  try {
    json = JSON.stringify(raw);
  } catch {
    return fail('INVALID_INPUT', 'Locked could not read that request. Reload this page and try again.');
  }
  if (json === undefined) return fail('INVALID_INPUT', 'That request was empty. Reload this page and try again.');
  if (utf8Bytes(json) > EXTERNAL_MAX_BYTES) return fail('INVALID_INPUT', 'That request was too large. Reload this page and try again.');
  const r = ExternalMessageSchema.safeParse(raw);
  return r.success ? ok(r.data) : fail('INVALID_INPUT', 'Locked could not read that request. Reload this page and try again.');
}

// --- Internal commands (extension pages -> service worker) -----------------------------------------

const v = z.literal(1);
const SetInputSchema = BlockSetSchema.omit({ id: true, createdAt: true, updatedAt: true }).extend({ id: id12.optional() }).strict();

export const CommandSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('rule.add'), v, setId: id12, input: z.string().min(1).max(512), exactHost: z.boolean().optional() }),
  z.strictObject({ t: z.literal('rule.remove'), v, ruleId: id12 }),
  z.strictObject({ t: z.literal('set.upsert'), v, set: SetInputSchema }),
  z.strictObject({ t: z.literal('set.setEnabled'), v, setId: id12, enabled: z.boolean() }),
  z.strictObject({ t: z.literal('prefs.set'), v, prefs: PrefsSchema.partial().strict() }),
  z.strictObject({ t: z.literal('gate.open'), v, originalUrl: z.string().min(1).max(8192) }),
  z.strictObject({ t: z.literal('override.request'), v, gateKey: z.string().regex(/^[0-9a-f]{6,32}$/), category: OverrideCategorySchema, reason: z.string().max(500), durationMin: z.number().int() }),
  z.strictObject({ t: z.literal('override.revoke'), v, id: id12 }),
  z.strictObject({ t: z.literal('state.snapshot'), v, tabUrl: z.string().max(8192).optional() }),
  z.strictObject({ t: z.literal('stats.range'), v, from: dateKey, to: dateKey }),
  z.strictObject({ t: z.literal('data.export'), v }),
  z.strictObject({ t: z.literal('data.wipe'), v, confirm: z.literal(true) }),
  z.strictObject({ t: z.literal('preset.apply'), v, presetId }),
]);
export type Command = z.infer<typeof CommandSchema>;

export function parseCommand(raw: unknown): Result<Command> {
  const r = CommandSchema.safeParse(raw);
  return r.success ? ok(r.data) : fail('INVALID_INPUT', 'Locked could not read that command. Reload the page and try again.');
}

// --- Response envelope -----------------------------------------------------------------------------

export const ResponseSchema = z.union([
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.enum(ERROR_CODES), message: z.string(), gateKey: z.string().optional(), coolingEndsAt: z.number().optional(), suggestions: z.array(z.object({ pattern: z.string(), exactHost: z.boolean() })).optional() }) }),
]);

export interface ResponseError {
  readonly code: ErrorCode;
  readonly message: string;
  /** `FRICTION_REQUIRED`: the cooling-off gate to complete, then repeat the same command. */
  readonly gateKey?: string;
  readonly coolingEndsAt?: number;
  /** `PROTECTED_HOST`: narrower patterns the UI can offer (D20). */
  readonly suggestions?: readonly { readonly pattern: string; readonly exactHost: boolean }[];
}

export type Response<T = unknown> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: ResponseError };

export const okResponse = <T>(data: T): Response<T> => ({ ok: true, data });
export const errResponse = (code: ErrorCode, message: string, extra: Omit<ResponseError, 'code' | 'message'> = {}): Response<never> => ({ ok: false, error: { code, message, ...extra } });
