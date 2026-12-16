import { launch, sleep } from '../harness/chrome.ts';
import { buildSpikeExtension } from './lib/extVariants.ts';
import type { SpikeResult } from './types.ts';

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? NaN; };

export async function runAlarmSpikes(): Promise<SpikeResult[]> {
  const results: SpikeResult[] = [];
  const l = await launch(buildSpikeExtension('primary'));
  try {
    // ---- S-06 name limit + persistAcrossSessions
    const s06 = await l.sw.evaluate(async () => {
      const out: Record<string, unknown> = {};
      const when = Date.now() + 600000;
      const attempt = async (label: string, name: string, info: Record<string, unknown>) => {
        try { await chrome.alarms.create(name, info as never); out[label] = { ok: true }; }
        catch (e) { const err = e as Error; out[label] = { ok: false, errorName: err.name, isTypeError: e instanceof TypeError, message: String(err.message).slice(0, 220) }; }
      };
      await attempt('ascii1024', 'a'.repeat(1024), { when });
      await attempt('ascii1025', 'a'.repeat(1025), { when });
      await attempt('fourByteChars256_1024bytes', '😀'.repeat(256), { when });
      await attempt('fourByteChars257_1028bytes', '😀'.repeat(257), { when });
      await attempt('persistAcrossSessionsTrue', 'p-true', { when, persistAcrossSessions: true });
      await attempt('persistAcrossSessionsFalse', 'p-false', { when, persistAcrossSessions: false });
      let syncThrow = false;
      try { const p = chrome.alarms.create('b'.repeat(1025), { when }); (p as Promise<void>)?.catch?.(() => {}); } catch { syncThrow = true; }
      out.throwsSynchronously = syncThrow;
      const all = await chrome.alarms.getAll();
      out.getAllShape = all.map((a) => ({ nameBytes: new TextEncoder().encode(a.name).length, keys: Object.keys(a) }));
      await chrome.alarms.clearAll();
      return out;
    });
    const o = s06 as Record<string, any>;
    const limitEnforced = o.ascii1024.ok === true && o.ascii1025.ok === false;
    results.push({
      id: 'S-06', question: 'alarms.create name over 1,024 bytes; persistAcrossSessions accepted',
      status: limitEnforced && o.persistAcrossSessionsTrue.ok ? 'PASS' : 'FAIL',
      observed: { chrome: l.version, ...o },
      decision: limitEnforced
        ? `Limit enforced on this Chrome (${l.version}): 1,024 ASCII bytes accepted, 1,025 rejected${o.ascii1025.isTypeError ? ' with a TypeError' : ` with ${o.ascii1025.errorName}`}; four-byte characters are counted in bytes (256 accepted: ${o.fourByteChars256_1024bytes.ok}, 257 rejected: ${!o.fourByteChars257_1028bytes.ok}). The error is delivered as ${o.throwsSynchronously ? 'a synchronous throw' : 'a rejected promise (not a synchronous throw)'}. alarmsAdapter must await and catch. persistAcrossSessions is accepted.`
        : 'Limit not enforced as documented on this Chrome; keep the 128-byte internal budget anyway.',
    });

    // ---- S-07 sub-30s one-shots and periodic
    await l.sw.evaluate(async () => {
      await chrome.storage.local.set({ alarmLog: [] });
      const now = Date.now();
      await chrome.alarms.create('t500ms', { when: now + 500 });
      await chrome.alarms.create('t2000ms', { when: now + 2000 });
      await chrome.alarms.create('d0.05min', { delayInMinutes: 0.05 });
      await chrome.alarms.create('p0.1min', { delayInMinutes: 0.1, periodInMinutes: 0.1 });
      await chrome.storage.local.set({ s07Start: now });
    });
    await sleep(21000);
    const page = await l.context.newPage();
    await page.goto(`chrome-extension://${l.extensionId}/options.html`);
    const log = await page.evaluate(async () => (await chrome.storage.local.get(['alarmLog', 's07Start'])) as { alarmLog: Array<{ name: string; scheduledTime: number; firedAt: number }>; s07Start: number });
    await l.sw.evaluate(() => chrome.alarms.clearAll());
    const by = (n: string) => log.alarmLog.filter((a) => a.name === n).map((a) => ({ afterCreateMs: a.firedAt - log.s07Start, lateVsScheduledMs: a.firedAt - a.scheduledTime }));
    const periodic = by('p0.1min');
    const gaps = periodic.slice(1).map((x, i) => x.afterCreateMs - (periodic[i]?.afterCreateMs ?? 0));
    const sub30 = ['t500ms', 't2000ms', 'd0.05min'].map((n) => ({ alarm: n, fires: by(n) }));
    const honored = by('t2000ms').length === 1 && (by('t2000ms')[0]?.afterCreateMs ?? 1e9) < 6000;
    results.push({
      id: 'S-07', question: 'One-shot alarm with when < 30 s from now; sub-30 s periodic',
      status: 'INFO',
      observed: { chrome: l.version, oneShots: sub30, periodicEvery6s: { fires: periodic.length, gapsMs: gaps } },
      decision: honored
        ? 'Sub-30 s one-shots fire on time on this Chrome (documented minimum is 1 s). Allowance boundary alarms alw:{setId} may therefore use the exact remaining time (clamped to >= 1 s). Periodic alarms still use >= 30 s by policy; sched:tick backstops late or missed one-shots.'
        : 'Sub-30 s one-shots are NOT honored on time; clamp boundary alarms to 30 s and rely on the allowance overshoot tolerance (<= 60 s).',
    });
  } finally {
    await l.close();
  }
  return results;
}

export async function runColdStartSpike(): Promise<SpikeResult[]> {
  const l = await launch(buildSpikeExtension('primary'));
  try {
    const hosts = Array.from({ length: 500 }, (_, i) => `site${i}.example${i % 13}.test`);
    const page = await l.context.newPage();
    await page.goto(`chrome-extension://${l.extensionId}/options.html`);
    await page.evaluate((h) => chrome.storage.local.set({ 'bench:hosts': h, benchResults: [] }), hosts);
    const cdp = await l.context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    const boot0 = (await page.evaluate(() => chrome.storage.local.get('bootCount')) as { bootCount: number }).bootCount;
    const cycles = 10;
    for (let i = 0; i < cycles; i++) {
      const before = (await page.evaluate(() => chrome.storage.local.get('benchResults')) as { benchResults: unknown[] }).benchResults.length;
      await page.evaluate(() => chrome.alarms.create('bench', { when: Date.now() + 1200 }));
      await sleep(200);
      await cdp.send('ServiceWorker.stopAllWorkers');
      for (let t = 0; t < 40; t++) {
        await sleep(250);
        const n = (await page.evaluate(() => chrome.storage.local.get('benchResults')) as { benchResults: unknown[] }).benchResults.length;
        if (n > before) break;
      }
    }
    const { benchResults, bootCount } = (await page.evaluate(() => chrome.storage.local.get(['benchResults', 'bootCount']))) as { benchResults: Array<{ mode: string; msSinceSwStart: number; readMs: number; compileMs: number; applyMs: number; rules: number; hosts: number }>; bootCount: number };
    const rulesCheck = await page.evaluate(async () => {
      const rules = await chrome.declarativeNetRequest.getDynamicRules();
      const unsupported: unknown[] = [];
      let maxLen = 0;
      for (const r of rules) {
        const rx = r.condition.regexFilter ?? '';
        maxLen = Math.max(maxLen, rx.length);
        const s = await chrome.declarativeNetRequest.isRegexSupported({ regex: rx });
        if (!s.isSupported) unsupported.push({ id: r.id, reason: s.reason });
      }
      return { count: rules.length, maxRegexSourceChars: maxLen, unsupported };
    });
    const noop = benchResults.filter((r) => r.mode === 'noop').map((r) => r.msSinceSwStart);
    const applied = benchResults.filter((r) => r.mode === 'applied').map((r) => r.msSinceSwStart);
    const restarts = bootCount - boot0;
    const p95 = pct(noop, 95);
    return [{
      id: 'S-09', question: 'SW cold-start reconcile time with 500 hosts (pack, hash, diff, apply)',
      status: restarts >= cycles - 1 && noop.length >= 5 && p95 <= 50 ? 'PASS' : 'FAIL',
      observed: { chrome: l.version, coldRestartsObserved: restarts, cyclesRequested: cycles, hosts: 500, dnrRules: rulesCheck, firstApplyMs: applied, noopWakeMsSinceSwStart: noop, noopP50: pct(noop, 50), noopP95: p95, detail: benchResults },
      decision: p95 <= 50
        ? 'Cold wake + reconcile (no-op diff) finishes within the 50 ms budget at 500 hosts on this machine; matcher snapshot caching in storage.session stays an optimization, not a requirement. Re-measured on CI hardware in S3 (I-SW-01).'
        : 'Over budget: cache the compiled matcher snapshot and the DNR hash in storage.session and skip recompilation on wake.',
    }];
  } finally {
    await l.close();
  }
}
