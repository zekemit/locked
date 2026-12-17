import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../src/errors.ts';
import { CommandSchema, EXTERNAL_MAX_BYTES, ExternalMessageSchema, parseCommand, parseExternal, ResponseSchema, okResponse, errResponse, PROTOCOL_VERSION } from '../../src/protocol.ts';

describe('U-PRO-01 external schemas', () => {
  const valid = [
    { type: 'PING_EXTENSION', protocol: 1 },
    { type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '7d' },
    { type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '30d' },
    { type: 'OPEN_EXTENSION_DASHBOARD', protocol: 1 },
    { type: 'OPEN_EXTENSION_DASHBOARD', protocol: 1, route: 'journal' },
    { type: 'PROPOSE_PRESET', protocol: 1, presetId: 'deep-work' },
  ];
  it.each(valid)('accepts %j', (msg) => {
    const r = parseExternal(msg);
    expect(r.ok, JSON.stringify(msg)).toBe(true);
  });
  it('rejects extra keys (strict)', () => {
    for (const msg of valid) expect(parseExternal({ ...msg, extra: 1 }).ok, JSON.stringify(msg)).toBe(false);
  });
  it('rejects wrong types, bad enum values and unknown types', () => {
    const bad = [
      { type: 'PING_EXTENSION', protocol: '1' },
      { type: 'PING_EXTENSION', protocol: 2 },
      { type: 'GET_ANALYTICS_SUMMARY', protocol: 1, range: '90d' },
      { type: 'GET_ANALYTICS_SUMMARY', protocol: 1 },
      { type: 'OPEN_EXTENSION_DASHBOARD', protocol: 1, route: '../../etc' },
      { type: 'OPEN_EXTENSION_DASHBOARD', protocol: 1, route: 5 },
      { type: 'PROPOSE_PRESET', protocol: 1, presetId: '' },
      { type: 'PROPOSE_PRESET', protocol: 1, presetId: 'x'.repeat(65) },
      { type: 'PROPOSE_PRESET', protocol: 1, presetId: 'Deep Work!' },
      { type: 'PROPOSE_PRESET', protocol: 1, presetId: { id: 'deep-work' } },
      { type: 'ADD_RULE', protocol: 1, pattern: 'reddit.com' },
      { type: 'UNKNOWN', protocol: 1 },
      { type: 'PING_EXTENSION' },
      { protocol: 1 },
      {},
      null,
      undefined,
      'PING_EXTENSION',
      42,
      [],
    ];
    for (const msg of bad) {
      const r = parseExternal(msg);
      expect(r.ok, JSON.stringify(msg)).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('INVALID_INPUT');
    }
  });
  it('rejects bodies over 4 KB before schema parsing', () => {
    expect(EXTERNAL_MAX_BYTES).toBe(4096);
    const r = parseExternal({ type: 'PROPOSE_PRESET', protocol: 1, presetId: 'deep-work', pad: 'x'.repeat(5000) });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.reason).toMatch(/too large/i);
    const edge = parseExternal({ type: 'PING_EXTENSION', protocol: 1 });
    expect(edge.ok).toBe(true);
  });
  it('does not throw on cyclic or non-JSON input', () => {
    const c: Record<string, unknown> = { type: 'PING_EXTENSION', protocol: 1 };
    c.self = c;
    expect(parseExternal(c).ok).toBe(false);
    expect(parseExternal({ type: 'PING_EXTENSION', protocol: 1, n: 10n }).ok).toBe(false);
  });
  it('PROTOCOL_VERSION is 1 and the union is a discriminated union over `type`', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(ExternalMessageSchema.safeParse({ type: 'PING_EXTENSION', protocol: 1 }).success).toBe(true);
  });
});

describe('U-PRO-02 internal commands and response envelope', () => {
  const cmds: Array<Record<string, unknown>> = [
    { t: 'rule.add', v: 1, setId: 'setAAAAAAAAA', input: 'reddit.com' },
    { t: 'rule.add', v: 1, setId: 'setAAAAAAAAA', input: 'www.reddit.com', exactHost: true },
    { t: 'rule.remove', v: 1, ruleId: 'ruleAAAAAAAA' },
    { t: 'set.upsert', v: 1, set: { name: 'Deep Work', mode: 'schedule', enabled: true, schedules: [{ days: [1], startMinute: 540, endMinute: 1020 }], coolingOffSec: 10, requireOverrideReason: true, minReasonLength: 12, maxOverrideDurationMin: 15 } },
    { t: 'set.setEnabled', v: 1, setId: 'setAAAAAAAAA', enabled: false },
    { t: 'prefs.set', v: 1, prefs: { theme: 'dark' } },
    { t: 'gate.open', v: 1, originalUrl: 'https://reddit.com/r/all' },
    { t: 'override.request', v: 1, gateKey: 'abcdef0123', category: 'urgent_work', reason: 'Need to answer a client question', durationMin: 15 },
    { t: 'override.revoke', v: 1, id: 'ovrAAAAAAAAA' },
    { t: 'state.snapshot', v: 1, tabUrl: 'https://reddit.com/' },
    { t: 'state.snapshot', v: 1 },
    { t: 'stats.range', v: 1, from: '2026-06-01', to: '2026-06-10' },
    { t: 'data.export', v: 1 },
    { t: 'data.wipe', v: 1, confirm: true },
    { t: 'preset.apply', v: 1, presetId: 'deep-work' },
  ];
  it.each(cmds)('parses %j', (c) => {
    const r = parseCommand(c);
    expect(r.ok, JSON.stringify(c)).toBe(true);
  });
  it('covers every documented command', () => {
    const names = new Set(cmds.map((c) => c.t));
    for (const n of ['rule.add', 'rule.remove', 'set.upsert', 'set.setEnabled', 'prefs.set', 'gate.open', 'override.request', 'override.revoke', 'state.snapshot', 'stats.range', 'data.export', 'data.wipe', 'preset.apply']) expect(names.has(n), n).toBe(true);
  });
  it('rejects malformed commands with INVALID_INPUT', () => {
    const bad = [
      { t: 'rule.add', v: 1, setId: 'x', input: 'a.com' },
      { t: 'rule.add', v: 2, setId: 'setAAAAAAAAA', input: 'a.com' },
      { t: 'rule.add', v: 1, setId: 'setAAAAAAAAA', input: '' },
      { t: 'override.request', v: 1, gateKey: 'k', category: 'bad', reason: 'x', durationMin: 15 },
      { t: 'override.request', v: 1, gateKey: 'abcdef0123', category: 'other', reason: 'x'.repeat(2000), durationMin: 15 },
      { t: 'data.wipe', v: 1, confirm: false },
      { t: 'data.wipe', v: 1 },
      { t: 'stats.range', v: 1, from: '2026-6-1', to: '2026-06-10' },
      { t: 'nope', v: 1 },
      { t: 'data.export', v: 1, extra: true },
      null,
    ];
    for (const c of bad) {
      const r = parseCommand(c);
      expect(r.ok, JSON.stringify(c)).toBe(false);
      if (!r.ok) expect(ERROR_CODES).toContain(r.error.code);
    }
  });
  it('response envelopes: ok carries data, errors use the enumerated code list', () => {
    expect(okResponse({ a: 1 })).toEqual({ ok: true, data: { a: 1 } });
    expect(errResponse('COOLING_OFF_ACTIVE', 'wait')).toEqual({ ok: false, error: { code: 'COOLING_OFF_ACTIVE', message: 'wait' } });
    expect(ResponseSchema.safeParse({ ok: true, data: 1 }).success).toBe(true);
    expect(ResponseSchema.safeParse({ ok: false, error: { code: 'COOLING_OFF_ACTIVE', message: 'm' } }).success).toBe(true);
    expect(ResponseSchema.safeParse({ ok: false, error: { code: 'NOT_A_CODE', message: 'm' } }).success).toBe(false);
    expect(ResponseSchema.safeParse({ ok: false, error: { code: 'INTERNAL' } }).success).toBe(false);
    for (const code of ERROR_CODES) expect(ResponseSchema.safeParse({ ok: false, error: { code, message: 'm' } }).success, code).toBe(true);
    expect(ERROR_CODES).toEqual(['INVALID_INPUT', 'PROTECTED_HOST', 'UNSUPPORTED_PATTERN', 'COOLING_OFF_ACTIVE', 'REASON_TOO_SHORT', 'DURATION_NOT_ALLOWED', 'FRICTION_REQUIRED', 'QUOTA_EXCEEDED', 'ENGINE_DEGRADED', 'RATE_LIMITED', 'FORBIDDEN', 'INTERNAL']);
  });
  it('CommandSchema is exported for sender-side typing', () => {
    expect(CommandSchema.safeParse({ t: 'data.export', v: 1 }).success).toBe(true);
  });
});
