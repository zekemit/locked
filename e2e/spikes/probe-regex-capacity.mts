import { launch } from '../harness/chrome.ts';
import { buildSpikeExtension } from './lib/extVariants.ts';
const l = await launch(buildSpikeExtension('primary'));
const out = await l.sw.evaluate(async () => {
  const esc = (h: string) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const forms: Record<string, (alt: string) => string> = {
    'F0 star-group (spec draft)': (a) => `^https?://(?:[^/:?#]+\\.)*(?:${a})(?::\\d+)?(?:[/?#]|$)`,
    'F1 optional prefix': (a) => `^https?://(?:[^/:?#]*\\.)?(?:${a})(?::\\d+)?(?:[/?#]|$)`,
    'F2 optional prefix + userinfo': (a) => `^https?://(?:[^/?#@]*@)?(?:[^/:?#]*\\.)?(?:${a})(?::\\d+)?(?:[/?#]|$)`,
    'F3 no subdomain prefix': (a) => `^https?://(?:${a})(?::\\d+)?(?:[/?#]|$)`,
    'F4 prefix, no port group': (a) => `^https?://(?:[^/:?#]*\\.)?(?:${a})(?:[:/?#]|$)`,
  };
  const res: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(forms)) {
    let best = 0, bestChars = 0;
    for (let n = 1; n <= 80; n++) {
      const hosts = Array.from({ length: n }, (_, i) => `site${i}.example${i % 13}.test`).map(esc);
      const regex = f(hosts.join('|'));
      const s = await chrome.declarativeNetRequest.isRegexSupported({ regex });
      if (!s.isSupported) break;
      best = n; bestChars = regex.length;
    }
    res[name] = { maxHostsAt21Chars: best, chars: bestChars };
  }
  // realistic short hosts
  const short = ['reddit.com','x.com','youtube.com','facebook.com','instagram.com','tiktok.com','twitter.com','news.ycombinator.com','netflix.com','twitch.tv'];
  const r = `^https?://(?:[^/:?#]*\\.)?(?:${short.map(esc).join('|')})(?::\\d+)?(?:[/?#]|$)`;
  res.realistic10 = { chars: r.length, ...(await chrome.declarativeNetRequest.isRegexSupported({ regex: r })) };
  // semantics check against JS regex for F2
  const rx = new RegExp(forms['F2 optional prefix + userinfo']!('reddit\\.com|x\\.com'));
  res.semantics = Object.fromEntries(['https://reddit.com/','https://old.reddit.com/a','https://notreddit.com/','https://reddit.com.evil.com/','https://reddit.com@evil.com/','https://evil.com@reddit.com/','https://evil.com@x.reddit.com:8080/p?q=1','http://x.com','https://fax.com/'].map((u) => [u, rx.test(u)]));
  return res;
});
console.log(JSON.stringify(out, null, 1));
await l.close();
