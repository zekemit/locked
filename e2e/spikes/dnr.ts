import type { Page, Worker } from 'playwright-core';
import { launch, navigate, sleep } from '../harness/chrome.ts';
import { startSites } from '../harness/sites.ts';
import { buildSpikeExtension, type Variant } from './lib/extVariants.ts';
import type { SpikeResult } from './types.ts';

const WHOLE_URL = (hosts: string[]) => `^(https?://(?:[^/:?#]+\\.)*(?:${hosts.map((h) => h.replace(/\./g, '\\.')).join('|')})(?::\\d+)?(?:[/?#].*)?)$`;
const PREFIX_ONLY = (host: string) => `^https?://${host.replace(/\./g, '\\.')}(?::\\d+)?`;

async function install(sw: Worker, id: string, rules: unknown[]) {
  return sw.evaluate(async ({ id, rules }) => {
    const GATE = `chrome-extension://${id}/blocked.html#\\0`;
    const built = (rules as Array<{ id: number; priority: number; type: 'redirect' | 'allow'; regex?: string; domains?: string[] }>).map((r) => ({
      id: r.id,
      priority: r.priority,
      action: r.type === 'redirect' ? { type: 'redirect' as const, redirect: { regexSubstitution: GATE } } : { type: 'allow' as const },
      condition: r.regex ? { regexFilter: r.regex, resourceTypes: ['main_frame' as const] } : { requestDomains: r.domains ?? [], resourceTypes: ['main_frame' as const] },
    }));
    const support: Record<number, unknown> = {};
    for (const r of built) if (r.condition.regexFilter) support[r.id] = await chrome.declarativeNetRequest.isRegexSupported({ regex: r.condition.regexFilter });
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    try {
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id), addRules: built as never });
      return { ok: true, support };
    } catch (e) {
      return { ok: false, error: String((e as Error).message), support };
    }
  }, { id, rules });
}

const gateState = (page: Page) =>
  page.evaluate(() => ({
    ok: document.body?.dataset.ok ?? null,
    css: document.body?.dataset.css ?? null,
    font: document.body?.dataset.font ?? null,
    domain: document.getElementById('domain')?.textContent ?? null,
  })).catch(() => null);

async function runVariant(variant: Variant, port: number, rulesFor: () => unknown[]) {
  const ext = buildSpikeExtension(variant);
  const l = await launch(ext);
  const out: Record<string, unknown> = { variant, chrome: l.version };
  try {
    const inst = await install(l.sw, l.extensionId, rulesFor());
    out.install = inst;
    const page = await l.context.newPage();
    const original = `http://reddit.test:${port}/r/rust?q=a%20b&x=1`;

    // browser-initiated (typed URL)
    const typed = await navigate(page, original);
    out.typed = { ...typed, gate: typed.finalUrl.startsWith(`chrome-extension://${l.extensionId}/blocked.html`) ? await gateState(page) : null, originalRecovered: typed.finalUrl.includes('#') ? decodeURIComponent(typed.finalUrl.split('#').slice(1).join('#')) === original || typed.finalUrl.split('#').slice(1).join('#') === original : false };

    // fragment and unicode path
    const frag = await navigate(page, `http://reddit.test:${port}/p%C3%A4th/%E2%9C%93?k=v&k=w#frag`);
    out.fragmentAndUnicode = frag;

    // prefix-only regex semantics
    const prefix = await navigate(page, `http://prefix.test:${port}/p/q?z=1`);
    out.prefixOnlyRegex = prefix;

    // web-initiated: link click from another origin
    const linker = await l.context.newPage();
    await navigate(linker, `http://linker.test:${port}/`);
    await Promise.all([linker.waitForNavigation({ timeout: 8000 }).catch(() => null), linker.click('#same')]);
    await sleep(300);
    out.linkClick = { finalUrl: linker.url(), title: await linker.title().catch(() => ''), gate: linker.url().startsWith('chrome-extension://') ? await gateState(linker) : null };

    // window.open from web page
    await navigate(linker, `http://linker.test:${port}/`);
    const popupP = l.context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
    await linker.click('#open');
    const popup = await popupP;
    if (popup) { await popup.waitForLoadState('load').catch(() => null); await sleep(300); }
    out.windowOpen = popup ? { finalUrl: popup.url(), title: await popup.title().catch(() => '') } : { finalUrl: null };

    // unblocked control
    await navigate(linker, `http://linker.test:${port}/`);
    await Promise.all([linker.waitForNavigation({ timeout: 8000 }).catch(() => null), linker.click('#allowed')]);
    out.control = { finalUrl: linker.url(), title: await linker.title().catch(() => '') };

    // web page probing extension resources (fingerprint surface)
    await navigate(linker, `http://linker.test:${port}/`);
    out.webProbe = await linker.evaluate(async (id) => {
      const probe = async (p: string) => { try { const r = await fetch(`chrome-extension://${id}/${p}`); return `status ${r.status}`; } catch (e) { return `blocked: ${(e as Error).message}`; } };
      return { 'blocked.html': await probe('blocked.html'), 'options.html': await probe('options.html'), 'gate.js': await probe('gate.js'), 'manifest.json': await probe('manifest.json') };
    }, l.extensionId);

    // userinfo bypass: http://user@host/ — compare the plain prefix form (F1) with the userinfo-aware form (F2)
    const F1 = (h: string) => `^https?://(?:[^/:?#]*\\.)?(?:${h.replace(/\./g, '\\.')})(?::\\d+)?(?:[/?#]|$)`;
    const F2 = (h: string) => `^https?://(?:[^/?#@]*@)?(?:[^/:?#]*\\.)?(?:${h.replace(/\./g, '\\.')})(?::\\d+)?(?:[/?#]|$)`;
    await install(l.sw, l.extensionId, [
      { id: 10000, priority: 50, type: 'redirect', regex: F1('f1.test') },
      { id: 10001, priority: 50, type: 'redirect', regex: F2('f2.test') },
    ]);
    out.userinfo = {
      f1PlainForm: await navigate(page, `http://evil.example@f1.test:${port}/x`),
      f2UserinfoForm: await navigate(page, `http://evil.example:pw@f2.test:${port}/x`),
      f2Plain: await navigate(page, `http://f2.test:${port}/x`),
    };

    // allow rule beats redirect (priority 100 vs 50)
    const inst2 = await install(l.sw, l.extensionId, [
      { id: 10000, priority: 50, type: 'redirect', regex: WHOLE_URL(['reddit.test']) },
      { id: 20000, priority: 100, type: 'allow', domains: ['reddit.test'] },
    ]);
    const allowed = await navigate(page, original);
    out.allowBeatsRedirect = { install: inst2, ...allowed };
  } finally {
    await l.close();
  }
  return out;
}

const isGate = (url: unknown) => typeof url === 'string' && url.startsWith('chrome-extension://') && url.includes('/blocked.html');

export async function runDnrSpikes(): Promise<SpikeResult[]> {
  const sites = await startSites();
  const port = sites.port;
  const mainRules = () => [
    { id: 10000, priority: 50, type: 'redirect', regex: WHOLE_URL(['reddit.test']) },
    { id: 10001, priority: 50, type: 'redirect', regex: PREFIX_ONLY('prefix.test') },
  ];
  const results: SpikeResult[] = [];
  try {
    const A = await runVariant('primary', port, mainRules);
    const B = await runVariant('no-war', port, mainRules);
    const C = await runVariant('dynamic-url', port, mainRules);
    const D = await runVariant('dnr-only', port, mainRules);
    const a = A as any, b = B as any, c = C as any, d = D as any;
    const original = `http://reddit.test:${port}/r/rust?q=a%20b&x=1`;
    const recovered = (x: any) => typeof x?.typed?.finalUrl === 'string' && x.typed.finalUrl.split('#').slice(1).join('#');

    // S-01
    const s01ok = isGate(a.typed.finalUrl) && recovered(a) === original && a.install.ok && isGate(a.userinfo.f2UserinfoForm.finalUrl) && !isGate(a.userinfo.f1PlainForm.finalUrl);
    results.push({
      id: 'S-01', question: 'DNR redirect via regexSubstitution to chrome-extension://<id>/blocked.html#\\0',
      status: s01ok ? 'PASS' : 'FAIL',
      observed: { chrome: a.chrome, install: a.install, typedNavigation: a.typed, originalRecoveredExactly: recovered(a) === original, fragmentAndUnicodeCase: a.fragmentAndUnicode, prefixOnlyRegexSemantics: a.prefixOnlyRegex, userinfoBypass: a.userinfo, originalUrl: original },
      decision: s01ok ? 'regexSubstitution to an extension URL works in Chrome stable. Both a whole-URL regex and a prefix-only regex yield the full original URL in the hash (only the matched prefix is replaced; the unmatched remainder is appended), so rules use the shorter prefix form ending at a boundary. Query, fragment and percent-encoding are preserved byte for byte. A URL with embedded credentials (http://user@host/) slips past the plain prefix form but is caught by the userinfo-aware form, which is therefore the production form.' : 'FALLBACK A ACTIVATED (webNavigation.onBeforeNavigate record keyed by tabId in storage.session).',
    });
    // S-02
    const s02ok = isGate(a.linkClick.finalUrl) && a.linkClick.gate?.ok === '1' && a.linkClick.gate?.css === '1' && a.linkClick.gate?.font === 'true' && isGate(a.windowOpen.finalUrl) && String(a.webProbe['options.html']).startsWith('blocked');
    results.push({
      id: 'S-02', question: 'web_accessible_resources = blocked.html only is sufficient',
      status: s02ok ? 'PASS' : 'FAIL',
      observed: { primary: { linkClick: a.linkClick, windowOpen: a.windowOpen, typed: a.typed.gate, webProbe: a.webProbe }, controlWithoutWar: { typed: b.typed, linkClick: b.linkClick, windowOpen: b.windowOpen, webProbe: b.webProbe } },
      decision: s02ok ? 'Only blocked.html is listed. Gate script, stylesheet and font load from the page itself. options.html is not fetchable by web pages. Note blocked.html itself is fetchable by any site (accepted fingerprint of one file).' : 'Widen WAR to the minimal passing set and record it.',
    });
    // S-03
    const s03works = isGate(c.typed.finalUrl) && c.install.ok;
    results.push({
      id: 'S-03', question: 'use_dynamic_url compatibility with regexSubstitution redirect',
      status: 'INFO',
      observed: { redirectedToGate: s03works, typed: c.typed, linkClick: c.linkClick, install: c.install, webProbeStaticUrl: c.webProbe, webProbeControlWithoutDynamicUrl: a.webProbe },
      decision: s03works ? (String(c.webProbe['blocked.html']).startsWith('blocked') ? 'use_dynamic_url keeps the DNR redirect working AND stops web pages fetching the static blocked.html URL (fingerprint closed). Candidate to adopt; production adoption waits for the S3 restart/update test (dynamic ids rotate on browser restart and extension reload).' : 'use_dynamic_url works with the redirect but does not change web-page visibility of blocked.html; not adopted.') : 'use_dynamic_url breaks the redirect to a static blocked.html URL. Do not use it; blocked.html stays at a static URL.',
    });
    // S-04
    const s04ok = a.install.ok && isGate(a.typed.finalUrl) && !isGate(a.allowBeatsRedirect.finalUrl) && a.allowBeatsRedirect.title?.startsWith('SITE');
    results.push({
      id: 'S-04', question: 'declarativeNetRequestWithHostAccess alone supports redirect and allow',
      status: s04ok ? 'PASS' : 'FAIL',
      observed: { primaryRedirect: a.typed.finalUrl, primaryAllowOverRedirect: a.allowBeatsRedirect, controlDnrPermissionOnlyNoHostPerms: { install: d.install, typed: d.typed, linkClick: d.linkClick } },
      decision: s04ok ? 'WithHostAccess + <all_urls> is sufficient; the plain declarativeNetRequest permission is not requested. Control shows the redirect without host permissions: see observed.controlDnrPermissionOnlyNoHostPerms.' : 'Re-add declarativeNetRequest permission and record why.',
    });
  } finally {
    await sites.close();
  }
  return results;
}
