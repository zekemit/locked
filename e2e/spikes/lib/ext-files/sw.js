// Spike service worker: records alarm firings and runs the S-09 reconcile benchmark on the 'bench' alarm.
chrome.alarms.onAlarm.addListener(async (alarm) => {
  const firedAt = Date.now();
  const { alarmLog = [] } = await chrome.storage.local.get('alarmLog');
  alarmLog.push({ name: alarm.name, scheduledTime: alarm.scheduledTime, firedAt, sinceSwStartMs: Math.round(performance.now()) });
  await chrome.storage.local.set({ alarmLog });
  if (alarm.name === 'bench') { try { await bench(); } catch (e) { await chrome.storage.local.set({ benchError: String(e && e.message || e) }); } }
});
chrome.storage.local.get('bootCount').then(({ bootCount = 0 }) => chrome.storage.local.set({ bootCount: bootCount + 1 }));

const GATE = () => `chrome-extension://${chrome.runtime.id}/blocked.html#\\0`;
const esc = (h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// RE2 memory limit finding (S-09): an alternation holds ~100 literal host characters per rule, not 20 hosts.
function pack(hosts, maxLiteralChars = 80) {
  const chunks = [];
  let cur = [];
  let lit = 0;
  for (const h of hosts) {
    if (cur.length && lit + h.length > maxLiteralChars) { chunks.push(cur); cur = []; lit = 0; }
    cur.push(esc(h));
    lit += h.length;
  }
  if (cur.length) chunks.push(cur);
  return chunks.map((c, i) => ({
    id: 10000 + i,
    priority: 50,
    action: { type: 'redirect', redirect: { regexSubstitution: GATE() } },
    condition: { regexFilter: `^https?://(?:[^/?#@]*@)?(?:[^/:?#]*\\.)?(?:${c.join('|')})(?::\\d+)?(?:[/?#]|$)`, resourceTypes: ['main_frame'] },
  }));
}
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h); };

async function bench() {
  const marks = { start: performance.now() };
  const { 'bench:hosts': hosts = [], 'engine:dnrHash': stored } = await chrome.storage.local.get(['bench:hosts', 'engine:dnrHash']);
  marks.read = performance.now();
  const rules = pack(hosts);
  marks.compile = performance.now();
  const h = hash(JSON.stringify(rules));
  let mode = 'noop';
  if (h !== stored) {
    mode = 'applied';
    for (const r of rules) { const sup = await chrome.declarativeNetRequest.isRegexSupported({ regex: r.condition.regexFilter }); if (!sup.isSupported) throw new Error('unsupported regex ' + r.id + ' ' + sup.reason); }
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id), addRules: rules });
    await chrome.storage.local.set({ 'engine:dnrHash': h });
  }
  marks.apply = performance.now();
  const { benchResults = [] } = await chrome.storage.local.get('benchResults');
  benchResults.push({ mode, hosts: hosts.length, rules: rules.length, msSinceSwStart: Math.round(marks.apply * 10) / 10, readMs: +(marks.read - marks.start).toFixed(1), compileMs: +(marks.compile - marks.read).toFixed(1), applyMs: +(marks.apply - marks.compile).toFixed(1) });
  await chrome.storage.local.set({ benchResults });
}
