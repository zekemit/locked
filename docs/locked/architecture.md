# Locked — architecture.md (Stage 1 lock)

Status: **LOCKED by Andrew on 2026-12-16. Slice 0 complete, results in section 12.** Supersedes `01-architecture-spec` where section 0 lists a delta. Facts marked [V] were checked against current Chrome and Cloudflare docs on 2026-12-16. Facts marked [S] are unverified and gated by a Slice 0 spike (section 12).

## 0. Deltas from 01-architecture-spec and 02-design-system

| # | Delta | Why |
|---|---|---|
| D1 | Alarm minimum is no longer 30 s. Current docs say 1 s [V]. Policy stays: periodic alarms >= 30 s, one-shots may be shorter. The 1,024-byte name limit is confirmed: Chrome 148-149 warn, Chrome 150 throws [V]. `persistAcrossSessions` (Chrome 150+, default true) is set explicitly [V]. | Spec's 30 s claim is outdated; design must not depend on it either way. |
| D2 | Gate URL is `blocked.html#<original URL>`, produced by a DNR `regexSubstitution` redirect [S, spike S-01]. Replaces `?ruleId=&setId=`. Fallback: `webNavigation.onBeforeNavigate` records the URL per tab. | `extensionPath` redirects cannot carry the original URL. Without it the gate cannot know the domain or restore the deep link. |
| D3 | `BlockRule.dnrRuleId` removed. Rules compile into packed regex chunks, so rule to DNR rule is not 1:1. Added: `DailyStats.setTimeSpentSec`, `ActiveOverride.scope`, `OverrideLog.incognito`. | Schema must match the compiler. Allowance metering is per set. |
| D4 | Priority tier 10 removed. Only 100 (allow/override) and 50 (redirect). | No category rules exist in the schema. |
| D5 | `web_accessible_resources` lists only `blocked.html`. Its scripts, CSS and fonts are same-origin once the page is an extension page [S, spike S-02]. | Smaller fingerprinting surface than listing chunks and fonts. |
| D6 | Permissions: `declarativeNetRequestWithHostAccess`, `storage`, `alarms`, `webNavigation`, `idle`; host `<all_urls>`. No `tabs`, no `favicon`, no `unlimitedStorage`, no `declarativeNetRequestFeedback`. | Host access already exposes `tab.url`. Fewer warnings, fewer review questions [S, spike S-04]. |
| D7 | Hub headers: HSTS without `preload`; CSP without `style-src 'unsafe-inline'`; add `base-uri`, `form-action`, `object-src`, COOP. | `preload` is only valid from the apex `innocloud.net`; inline styles are avoidable in a CSR app [S, spike S-08]. |
| D8 | `.assetsignore` does not list `_headers` or `_redirects`. Cloudflare says `_headers` is not served as an asset [V]; effect of ignoring it is undocumented, so it is tested [S, spike S-05]. | Spec's hygiene advice risks silently dropping the headers. |
| D9 | New fourth package `packages/ui` (React, tokens, SVG charts, no `chrome.*`). | The hub's Companion Insights and the options dashboard must render identical charts from one source. Otherwise tokens and charts exist twice. |
| D10 | New external message `PROPOSE_PRESET {presetId}`. Id only, presets are bundled in the extension, nothing applies until the user confirms inside the extension. | The hub's "one-click presets" need a path that keeps the spec's rule that the web never mutates rules. |
| D11 | Weakening edits (remove rule, disable set, widen schedule, raise allowance, lower cooling-off) go through the same cooling-off gate and are journaled. Strengthening is instant. | Otherwise options.html is a frictionless bypass of the whole product. |
| D12 | Design tokens corrected for contrast (blueprint §1.1). `--font-feature-nums` is now `"tnum" 1` only: Geist Sans has `tnum` but no `zero`, and `ss01` has no verified effect (checked in the subset font's GSUB table). Added `--dur-breathe: 4000ms` for the gate ring pulse so the motion-token lint has no exceptions. | Five token pairs fail WCAG AA as published; font features measured, not assumed. |
| D13 | Extension ID is pinned: dev `key` in the manifest, production ID from the first Web Store upload, injected into the hub as `VITE_EXTENSION_ID`. | The hub cannot call `chrome.runtime.sendMessage` without the ID. |
| D14 | **Regex capacity is far lower than designed.** Chrome's RE2 memory limit is hit at about 100 literal host characters per rule (5 hosts of 21 chars pass, 6 fail, in every regex form tried), not 20 hosts per rule. Packing is by literal-character budget (<= 80) with `isRegexSupported` verification and automatic split on failure. Realistic capacity: roughly 3,000 to 6,000 hosts at the 1,000-regex-rule cap; warn at 800 rules. | Measured in Chrome 158 (S-09 probe). The earlier "~20,000 hosts" figure was wrong. |
| D15 | Production regex form is userinfo-aware: `^https?://(?:[^/?#@]*@)?(?:[^/:?#]*\.)?(?:H1\|H2)(?::\d+)?(?:[/?#]\|$)`. It matches only a prefix; `regexSubstitution` replaces that prefix and appends the rest of the URL, so the gate hash still holds the exact original URL. | S-01 measured that `http://evil@host/` bypasses the plain prefix form and is caught by this one. |
| D16 | `/assets/*` cache is `public, max-age=86400`, not `immutable`. | With SPA fallback a missing asset URL returns `200 text/html`; an immutable header would cache that HTML for a year, so a rollback to an older build could stay broken (S-05 probe). |
| D17 | Hover and press feedback use an `opacity` overlay (pseudo-element), never a colour transition. Motion lint allows transitions only on transform, opacity and clip-path. | Keeps motion compositor-only (V-MOT-02) and consistent with the skill's GPU-only law. |
| D18 | **D15 amended (parity fuzzer, 100,000 URLs, seed 20261216).** Production form is `^https?://(?:[^/?#@]*@)?(?:[^/:?#@]*\.)?(?:H1\|H2)\.?(?::\d+)?(?:[/?#]\|$)`: `@` is excluded from host classes, an optional trailing dot is accepted (`https://reddit.com./`), and the wildcard-subdomain prefix is `[^/:?#@]*\.` so empty-label hosts agree with the matcher. | Without these, `evaluateUrl` and the compiled regex disagreed on `http://reddit.com@evil.com/`, `https://reddit.com./` and `http://.example.org`. Named cases and the fuzz are in U-DNR-04; `n === 100000` is asserted. |
| D19 | `label.*` is lexical: the labels appear contiguously and at least one label follows, so `amazon.*` also matches `amazon.evil.com`. `*.host` means subdomains only (apex excluded). | One definition shared by matcher and DNR regex keeps parity. The UI must show the expansion (`explainPattern`). |
| D20 | Protected-host guard is conservative: a pattern is rejected when it matches a protected host and its path overlaps, so `google.com`, `*.google.com` and `google.*` are rejected. `www.google.com/search` (exact host) is allowed. `evaluateUrl` also always allows protected hosts. | Protects `locked.innocloud.net`, `innocloud.net`, the Web Store. Ancestor patterns would otherwise brick the hub or the store. |
| D21 | Public-suffix guard uses the ICANN section only, from npm `psl@1.15.0` via `tooling/gen-psl-guard.ts` (publicsuffix.org is blocked in the build sandbox). `blogspot.com` and `github.io` stay blockable. | A private-section suffix is a legitimate user target. |
| D22 | Allowance meter targets carry `setIds[]` and `audible` (spec had one `setId`). Overlapping sets are credited independently. | A URL can match several sets; one `setId` lost time for the others. |
| D23 | Streak counts a day when `blockedAttempts > 0` or any hourly block exists; no new `DailyStats` field. Migration registry is empty at schema v1 (the v1 to v2 chain is tested with injected steps). | Smallest schema that satisfies U-STA and U-STO tests. |
| D24 | **`use_dynamic_url: true` ships in production** on the one WAR entry (`blocked.html`). A web page can no longer `fetch` the gate, so the extension is not fingerprintable by a single request. | S-03 criterion met on Chrome 158: gate redirect works after browser restart, `runtime.reload` and a version update (I-SW-04), Layer 2 `tabs.update` to the static URL works, and a page `fetch` of `blocked.html` fails. Changes I-DNR-06 from "blocked.html loads" to "nothing loads". |
| D25 | **Weakening edits use repeat-after-cooling-off.** The first call returns `FRICTION_REQUIRED` with `gateKey` and `coolingEndsAt`; the person repeats the identical command after the wait. The gate record is a session key derived from a hash of the command, started from the persisted clock, never from the client. | No new message types; the UI shows a countdown and re-sends. Strengthening edits (adding rules) never wait. |
| D26 | **Engine caps a set at 1,500 rules** (`MAX_RULES_PER_SET`) and 64 sets; `RulesSchema` still parses up to 5,000 per set so a corrupt-but-valid blob is quarantined rather than half-loaded. | Found by the 6,000-host stress test, which quarantined a 6,000-rule set. Capacity tests now use 4 sets of 1,500. |
| D27 | **The alarm planner owns the whole alarm namespace.** Any alarm whose name is not one of `sched:tick`, `sched:next`, `stats:rollup`, `ovr:*`, `alw:*`, `focus:*` is removed on reconcile. | Observed in a real run (a foreign `probe:*` alarm was deleted on the next wake). Keeps I-ALM-01 "names equal the plan" true by construction. |
| D28 | **DECIDED by Andrew 2026-12-16: keep spanning, fail closed in v1.** A `"spanning"` extension cannot load its own pages into the main frame of an incognito tab (Chrome's incognito manifest docs; reproduced on Chrome 158: every extension page in an incognito window shows `ERR_BLOCKED_BY_CLIENT`). Rules still apply and the site never loads, but the gate, override and per-attempt stats cannot happen in incognito. Options and recommendation are in the Batch B report. | `incognito: "spanning"` (D6) is unchanged. Incognito users see Chrome's blocked error page; no gate, override or per-attempt stats there. Revisit a hub-hosted gate in S7 (bridge) only if asked. The options UI must say this plainly in the incognito setting (S6). |
| D29 | **A weakening settings edit is journaled as `OverrideLog { kind: 'edit', durationMin: 0 }`** once it passes the cooling-off (I-STO-03). `durationMin` is now `nonnegative`; `kind` is optional (absent means override). | One journal, one export, one place to look back honestly. The dashboard filters All / Overrides / Weakened blocks. Statistics are not touched by an edit. |
| D30 | **The sync mirror is push-only and pauses near the quota** (`syncMirror.ts`, status in local `engine:sync`). It never writes more than once per 5 s, skips an unchanged hash, pauses with `reason: quota` when `chunkSync` refuses (90 KB / 511 items), and never throws. Local stays authoritative; the dashboard shows the warning. **Deferred:** applying remote changes by `s:meta.rev` (pull) is not implemented; sync today is a backup mirror. | Meets I-STO-01 (pause, local works, warning, under 60 writes a minute). A pull path needs conflict rules and its own tests; it is not required by any Batch C test and is a candidate for S8. |
| D31 | **UI conventions.** No `style=` anywhere (SVG presentation attributes and static classes only; a static test scans `packages/ui`, `apps/extension` and `apps/web`). Pages read through `state.snapshot` (worker) and a read-only storage reader, and write only through commands (a static test forbids `storage.*.set/remove/clear` in UI code). A popup tab whose URL Chrome hides (`tab.url === undefined`, the `tabs` permission is omitted on purpose) is `restricted`. Tailwind v4 supplies only theme and preflight layers; every Locked class is unlayered, so it wins. | Keeps the extension CSP (`style-src 'self'`, `connect-src 'none'`) true by construction. |
| D32 | **Popup quick-block never weakens.** It adds to one of three named sets (Quick block, Focus session, Daily limit): a focus session never shortens, a daily limit never rises. Anything that would weaken goes through the dashboard and the D25 wait. A protected ancestor (`google.com`) still offers the exact host the person is on (`www.google.com`, D20). | The popup has no friction UI, so it must not be a way around friction. |
| D33 | **Incognito notice is informational and dismissible** (D28 stated plainly: no countdown, override or statistics in incognito, fails closed). Dismissal lives in the page's own `localStorage` (not `chrome.storage`, single writer). Settings shows a quiet status once access is granted. | A managed profile may forbid the toggle; the notice must never read as an error or block setup. |
| D34 | **Test builds run production React** (`NODE_ENV` pinned, `jsx.development: false`) so StrictMode double effects and dev warnings cannot make the real-Chrome suite behave differently from the shipped extension. | Found when a double `gate.open` inflated `attemptNo` in the test build only. |
| D35 | **The engine executes stored-data migrations.** `loadState` runs `migrate(bundle, from, to)` in memory over sets, rules, prefs and overrides when stored data is older than the build's schema; `reconcileLocked` writes the migrated values and the new `cfg:v` together, once, under the mutex. A step that throws leaves storage untouched and the engine read-only. `Ctx.schema` (default: core's version and steps) lets a test build ship a newer schema (`LOCKED_V11=1 wxt build --mode test`: manifest 1.1.0, schema 2). | Found by I-UPD-01: `planMigration` existed but nothing ran it, so a future schema bump would have shipped data the engine could not use. No real v1 to v2 data change exists yet; the 1.1.0 test build proves the mechanism with a no-op plus one visible rename. |
| D36 | **The popup does not parse URLs or know the public-suffix list.** The worker decides what the popup may offer (`engine/offer.ts`, returned as `state.snapshot.tab.offer`); `derivePopupState` only maps it. A snapshot without an offer degrades to a plain message, never a guess. | Popup JS was 130.6 KB gzip against a 120 KB budget, 32 KB of it the URL parser and public-suffix guard. Now 99.5 KB. One place owns domain logic. |
| D37 | **The hub header install button is hidden under 560 px.** | Chrome extensions cannot be installed on a phone, and the button appearing late wrapped the header and caused CLS 0.169 (Lighthouse 93). Now CLS 0 and 100. |
| D38 | **Accent budget enforced at runtime.** Field errors, invalid inputs and warning banners use primary text with weight 500 and a hairline border, not the accent. Only `.lk-pill--locked`, its dot and `.lk-ring__bar` use `--accent-signal*`. | The brief reserves the accent for lock status and friction; V-ACC-01 now walks every element on every surface in both themes. |
| D39 | **External bridge as built.** Check order: origin and frame (`FORBIDDEN`), sliding-window rate limit 20 per minute persisted in session storage (`ext:rl`, survives worker restarts, `RATE_LIMITED`), then size (4 KB) and strict Zod union (`INVALID_INPUT`), then dispatch under the engine mutex. `OPEN_EXTENSION_DASHBOARD` is also limited to one per 10 s. `PROPOSE_PRESET` validates against bundled presets and opens `options.html#/propose/<id>`; `preset.apply` runs only when Confirm is pressed. Responses carry `protocol: 1`; `PING_EXTENSION` returns version and `incognitoAllowed` (closes H-02). | Rejected senders consume none of the allowance and are rejected before any parsing. Nothing the hub sends can change a rule without a click inside the extension. |
| D40 | **Hub on Cloudflare as built.** `wrangler.jsonc` has no `main`, `workers_dev` and `preview_urls` off, a custom-domain route and SPA fallback. `_headers` applies the exact CSP (no `unsafe-inline`), HSTS without preload and nosniff to `/*`; only `/assets/*` gets a `Cache-Control` (86400, not immutable, D16) because `_headers` values for one header merge across rules. HTML keeps Cloudflare's default `public, max-age=0, must-revalidate`. A missing asset returns 200 `text/html` (SPA fallback). `_headers` is not in `.assetsignore` (D8). `deploy-web.yml` skips with a plain summary when a secret or the extension id variable is missing. | Verified locally against `wrangler dev` with the real `_headers`; only the live-domain repeats remain (S-05, C-DNS-01). The e2e hub build pins `NODE_ENV=production`, because vitest sets `test` and the hub then ships React's development bundle (3x the size). |
| D41 | **Visual baselines are renderer-specific.** `e2e/__snapshots__` (20 surfaces x 2 themes) records `meta.json` with platform and Chrome major. A matching renderer compares at 0.1% of pixels (channel jitter 3); any other renderer checks stability and non-blank captures only, and the test says which it did. Regenerate with `UPDATE_SNAPSHOTS=1`. | Pixel diffs across platforms or Chrome majors are noise, and a flaky gate gets switched off. |

## 1. Repository tree (locked)

```
locked/
├─ package.json  pnpm-workspace.yaml  .npmrc  .nvmrc(22)  tsconfig.base.json
├─ eslint.config.js  stylelint.config.js  .editorconfig  .gitignore  README.md
├─ architecture.md  tests.json
├─ .github/workflows/ ci.yml  deploy-web.yml  release-extension.yml
├─ tooling/ contrast-check.ts  gen-psl-guard.ts  subset-fonts.sh  manifest-audit.ts  accent-audit.ts  copy-lint.ts
├─ e2e/ fixtures/{spa-app,pwa-app,beforeunload-page}  harness/{launchExtension.ts,clock.ts,cdp.ts}  *.spec.ts
├─ packages/core/                     # zero chrome.*, zero React, zero DOM
│  ├─ package.json  tsconfig.json  vitest.config.ts
│  ├─ tokens/tokens.css               # single source of CSS tokens, exported as ./tokens.css
│  ├─ src/
│  │  ├─ index.ts  types.ts  schemas.ts  protocol.ts  presets.ts  errors.ts
│  │  ├─ url/       normalize.ts  parsePattern.ts  hostGuard.ts  psl-guard.generated.ts  explain.ts
│  │  ├─ match/     compileMatcher.ts  evaluateUrl.ts
│  │  ├─ schedule/  localClock.ts  isSetActiveAt.ts  nextTransition.ts
│  │  ├─ allowance/ meter.ts
│  │  ├─ override/  machine.ts  validate.ts  weakening.ts
│  │  ├─ dnr/       compileDnrRules.ts  idBands.ts  regexPack.ts  diffRules.ts
│  │  ├─ alarms/    names.ts  planAlarms.ts
│  │  ├─ stats/     reducers.ts  rollups.ts  streak.ts  summary.ts
│  │  └─ storage/   keys.ts  chunk.ts  migrate.ts
│  └─ test/  (mirrors src/, plus fixtures/ and property tests)
├─ packages/ui/                       # React 19 + Tailwind v4 primitives, zero chrome.*
│  └─ src/ primitives/{Button,Chip,SegmentedControl,Switch,Pill,Field,Kbd}.tsx
│          gate/{CoolingRing,OverrideForm,GateView}.tsx
│          charts/{Sparkline,HourHeatmap,HBars,StackedBar,ChartTable}.tsx  styles/base.css
├─ apps/extension/                    # WXT 0.21.x
│  ├─ wxt.config.ts  package.json  tsconfig.json  .env.example
│  ├─ public/ icon/*.png  fonts/{Geist-Variable,GeistMono-Variable}.latin.woff2
│  └─ src/
│     ├─ entrypoints/
│     │  ├─ background.ts             # registers every listener synchronously, then awaits ready()
│     │  ├─ popup/    index.html  main.tsx  App.tsx  states/*.tsx
│     │  ├─ blocked/  index.html  main.tsx  Gate.tsx   # emitted as blocked.html
│     │  └─ options/  index.html  main.tsx  routes/{Overview,BlockSets,Journal,Settings}.tsx
│     ├─ engine/    reconcile.ts  commands.ts  navGuard.ts  sweep.ts  meter.ts  gateSession.ts
│     ├─ adapters/  storageAdapter.ts  dnrAdapter.ts  alarmsAdapter.ts  tabsAdapter.ts
│     │             idleAdapter.ts  syncMirror.ts  messaging.ts  externalBridge.ts  incognito.ts
│     └─ ui/        hooks/useStorage.ts  hooks/useCommand.ts  theme.ts
└─ apps/web/                          # Vite + React 19 + Tailwind v4 → Workers Static Assets
   ├─ wrangler.jsonc  vite.config.ts  package.json  index.html  .env.example
   ├─ public/ _headers  .assetsignore  favicon.svg  fonts/*.woff2  robots.txt  .well-known/security.txt
   └─ src/ main.tsx  routes/{Home,Insights,Presets,Privacy,NotFound}.tsx
           bridge/{client.ts,detect.ts,useExtension.ts}
```

Core import rule (lint-enforced): `packages/core` imports nothing from `chrome`, `react`, `dom` types, or other workspace packages. `packages/ui` imports core only. Apps import both. Only `apps/extension/src/adapters/**` and `entrypoints/background.ts` may reference `chrome.*` outside UI pages. UI pages never call `storage.set`; all mutations are commands to the service worker (single writer).

## 2. Toolchain pins [V npm 2026-12-16]

Node >= 22 (WXT 0.21.5 requires it). pnpm 10. WXT 0.21.5 + `@wxt-dev/module-react`. React 19. TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). Tailwind CSS 4.x with `@tailwindcss/vite`. Zod 4. Vitest. Playwright. Wrangler 4.x. Fonts: `geist` npm package (SIL OFL), subset to Latin, self-hosted woff2. Exact versions are written into the lockfile in slice S0, not pinned in this document.

## 3. Manifest (generated by WXT; production values)

```
manifest_version 3 · minimum_chrome_version "128" · incognito "spanning"
permissions: declarativeNetRequestWithHostAccess, storage, alarms, webNavigation, idle
host_permissions: <all_urls>
background: service_worker (module)  ·  action: popup.html  ·  options_ui: { page: options.html, open_in_tab: true }
web_accessible_resources: [{ resources: ["blocked.html"], matches: ["<all_urls>"], use_dynamic_url: true }]   # D24
externally_connectable: { matches: ["https://locked.innocloud.net/*"] }   # dev adds http://localhost:5173/* via wxt manifest(env) function
content_security_policy.extension_pages: "script-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'none'"
key: present only in dev builds
```

`connect-src 'none'` makes "extension pages never touch the network" a browser-enforced guarantee, tested by I-PRV-01.

## 4. Enforcement model

### 4.1 Rule compilation (pure, in `core/dnr`)

- Input: `{ sets, rules, overrides, now, usage, gateBase }`. Output: `DnrRule[]` plus a content hash.
- Only **active** sets compile (section 5.1). Inactive sets cost zero DNR quota.
- Every redirect rule is a `regexFilter` + `regexSubstitution` rule with target `"<gateBase>/blocked.html#\\0"`. The regex matches a **prefix** of the URL (scheme, optional userinfo, optional subdomain labels, one of the packed hosts, optional port, then `/`, `?`, `#` or end). Chrome replaces only the matched prefix and appends the remainder, so the hash carries the exact original URL, including query, fragment and percent-encoding [V, S-01]. Path-prefix rules append `/prefix` before the boundary. RE2-safe constructs only.
- Packing (D14): a rule holds hosts until their combined literal length would exceed 80 characters; the adapter then calls `isRegexSupported` and splits any rule that returns `memoryLimitExceeded`. Measured in Chrome 158: 500 synthetic 21-char hosts compile to 162 rules, all supported.
- Quota math [V]: 1,000 regex rules, 5,000 unsafe dynamic rules (redirect is unsafe), 30,000 safe dynamic rules. Locked caps itself at 1,000 regex rules (about 3,000 to 6,000 hosts depending on host length) and warns at 800.
- `allow` rules (overrides) are safe rules, priority 100, `resourceTypes:["main_frame"]`, `requestDomains` (or a regex for path scopes). Redirect rules are priority 50. At equal priority Chrome prefers allow over redirect [V]; the explicit gap makes this irrelevant.
- **Session rules are not used.** Chrome documents no ordering between session, dynamic and static rulesets at equal priority [V]; one ruleset (dynamic) keeps behavior provable.
- ID bands (allocated only by `idBands.ts`): `1–999` reserved for tests and probes; `10,000–10,999` redirect chunks (position in the deterministic sort); `20,000–20,499` override allow rules (slot persisted in `ActiveOverride.dnrAllowRuleId`); `30,000+` reserved. Bands are rewritten wholesale by diff, never patched by hand.
- Apply: one `updateDynamicRules({removeRuleIds, addRules})` call per reconcile, only when the content hash differs from `engine:dnrHash`. The call is atomic, so a failure leaves the previous ruleset intact; the engine then sets `engine:degraded` and relies on Layer 2.

### 4.2 Layer 2 (navigation guard) — `engine/navGuard.ts`

Listeners (all registered synchronously at SW top level, URL-filtered to http/https): `webNavigation.onHistoryStateUpdated`, `onReferenceFragmentUpdated`, `onCommitted` (frame 0; covers bfcache restores and service-worker-served navigations that never hit the network), `tabs.onUpdated` (url/status). Decision = `evaluateUrl(matcherSnapshot, url, now)`; if blocked and no override covers it, `tabs.update(tabId, { url: gateBase/blocked.html#<original> })`. The matcher snapshot is cached in `storage.session` keyed by `engine:epoch` so a cold wake does not rebuild it from storage on every event. Expected visible flash on SPA bypass: under ~300 ms (cosmetic, accepted).

### 4.3 Sweep — `engine/sweep.ts`

Triggered after any reconcile that turns a rule on, any override expiry or revoke, allowance exhaustion, and every `sched:tick`. `tabs.query({})`, evaluate `tab.url ?? tab.pendingUrl`, redirect matches (incognito tabs included when allowed). Tabs that cancel navigation through `beforeunload` are retried next tick.

## 5. State machines

### 5.1 Set activation (derived, never stored)
`active(set, now, usage) = set.enabled && match(set.mode)`: `always` → true; `schedule` → in any window (overnight windows belong to their start day); `daily_allowance` → `usage[setId][dateKey] >= allowanceSec`; `focus_session` → `now < sessionEndsAt`. Re-evaluated on: `sched:next`, `sched:tick`, `alw:{setId}`, `focus:{setId}` alarms, any config change, SW wake. Only `engine:dnrHash` and `engine:epoch` are stored.

### 5.2 Gate and override
```
LOADING ──(read #url, match, load/create gate:{tabId}:{scope})──▶ COOLING(endsAt)
COOLING ──(now ≥ endsAt; endsAt persisted in storage.session)──▶ READY
READY ──(user opens form)──▶ EDITING ──(valid)──▶ SUBMITTING ──(SW: now ≥ endsAt && valid)──▶ GRANTED ──▶ navigate(original URL)
SUBMITTING ──(rejected)──▶ EDITING (inline error)   SUBMITTING ──(SW unreachable)──▶ EDITING (retry)
COOLING|READY|EDITING ──(Return to Focus)──▶ tab → chrome://newtab
GRANTED ──(expiresAt or revoke)──▶ EXPIRED ──▶ sweep
```
The countdown runs in the gate page from the persisted `endsAt`; a reload cannot shorten or restart it. The SW re-checks `endsAt` itself and never trusts a client timestamp. If the wall clock moves backwards, cooling-off restarts. One active override per scope; a repeat request returns the existing one.

### 5.3 Allowance meter
```
IDLE ──(focused/audible tab on metered host)──▶ RUNNING(startedAt) in storage.session
RUNNING ──(tab switch | window blur | idle/locked | alarm tick | rollover)──▶ flush(slice = min(now − startedAt, 120 s)) ──▶ IDLE or RUNNING
flush ──(used ≥ allowance)──▶ EXHAUSTED ──▶ reconcile + sweep
```
Checkpoint `meter:ckpt` (carrying `setIds[]` and `audible`, D22) is written to `storage.local` on every tick (60 s), so a browser crash loses at most one tick and a dead SW never inflates usage beyond the 120 s cap. While RUNNING, `alw:{setId}` is set to `now + remaining` as the exact-boundary alarm; `sched:tick` is the backstop.

### 5.4 Service worker lifecycle
`COLD_START → RECONCILING → READY → (30 s idle [V]) → TERMINATED`. Every handler starts with `await ready()`, which resolves immediately when the in-memory epoch equals `engine:epoch`, else runs `reconcileEngineState()`. Reconcile is idempotent, serialized by a module-level promise mutex (one SW instance), and does: load state → prune expired overrides → derive active sets → compile → diff/apply DNR → diff/apply alarms → sweep if rules were added → write `engine:*`. Triggers: `runtime.onStartup`, `onInstalled`, any alarm, `storage.onChanged` for `cfg:*`/`ovr:*` keys (engine keys are ignored to avoid loops), every command, first navigation event after a cold wake.

## 6. Alarm map

| Name | Kind | Purpose |
|---|---|---|
| `sched:tick` | periodic 1 min | reconcile, sweep retry, meter checkpoint |
| `sched:next` | one-shot | next schedule boundary from `nextTransition` (8-day horizon) |
| `ovr:{id}` | one-shot | override expiry |
| `alw:{setId}` | one-shot | allowance boundary while metering |
| `focus:{setId}` | one-shot | focus session end |
| `stats:rollup` | one-shot | next local midnight (recomputed through the calendar, not +24 h) |

IDs are 12-char `[A-Za-z0-9_-]`. `alarmName()` rejects anything over 128 bytes (internal budget, 8x under Chrome's 1,024-byte limit) and nothing user-supplied (domain, reason) is ever put in a name. All alarms are created with `persistAcrossSessions:true` and are still re-planned from state on every reconcile, because extension updates and profile edge cases can drop them.

## 7. Storage key map

| Area | Key | Value | Notes |
|---|---|---|---|
| local | `cfg:v` | number | schema version; unknown newer version → read-only safe mode |
| local | `cfg:sets` | `BlockSet[]` | authoritative read path for the engine |
| local | `cfg:rules:{setId}` | `BlockRule[]` | |
| local | `cfg:prefs` | prefs | theme, distractionCostSec, idle seconds, shareTopDomains (default false), onboarding flags |
| local | `ovr:active` | `ActiveOverride[]` | |
| local | `log:{YYYY-MM}` | `OverrideLog[]` | month shards; cap 5,000 total |
| local | `stats:{YYYY-MM-DD}` | `DailyStats` | retention 400 days |
| local | `meter:ckpt` | `{ startedAt, tabId, domain, setIds[], audible, ckptAt }` | crash recovery; recovers at most one 120 s slice |
| local | `engine:dnrHash`, `engine:epoch`, `engine:lastReconcile`, `engine:degraded` | | engine-written only |
| local | `quarantine:{ts}` | raw corrupt blob | one slot, max 64 KB |
| sync | `s:meta` | `{ v, rev, updatedAt }` | |
| sync | `s:set:{id}` | compact set | |
| sync | `s:rules:{setId}:{n}` | compact rule strings | chunks <= 6,144 B; total <= 90 KB of 102,400 [V] |
| sync | `s:prefs` | prefs subset | |
| session | `gate:{tabId}:{scopeHash}` | `{ startedAt, endsAt, scope, url, attemptNo }` | pruned at 30 min and on `tabs.onRemoved` |
| session | `meter:cur` | `{ target: { tabId, domain, setIds[], audible } \| null, idle, startedAt }` | |
| session | `matcher:snap` | compiled matcher + epoch | cold-start accelerator |
| session | `ext:rl` | per-origin message counters | rate limit |

Sync is a mirror, never a read path: local → sync is debounced (>= 5 s, <= 60 writes/min, under the 120/min and 1,800/hour limits [V]); remote changes are applied only when `s:meta.rev` is newer. Overrides, usage, logs and stats never sync. Rules use compact string encoding (`d|reddit.com|s`) so 1,500 rules fit.

## 8. Message bus

**Internal** (`runtime.sendMessage`, handler verifies `sender.id === chrome.runtime.id` and an extension-page sender URL; there are no content scripts). Request `{ t, v:1, ...payload }`, response `{ ok:true, data } | { ok:false, error:{ code, message } }`. Zod schemas live in `core/protocol.ts`.

Commands: `rule.add`, `rule.remove`, `set.upsert`, `set.setEnabled`, `prefs.set`, `gate.open {originalUrl}` → `{ match, coolingEndsAt, attemptNo }`, `override.request {gateKey, category, reason, durationMin}`, `override.revoke {id}`, `state.snapshot {tabUrl}`, `stats.range {from,to}`, `data.export`, `data.wipe`, `preset.apply {presetId}`. Weakening commands return `{ ok:false, error:{ code:"FRICTION_REQUIRED", gateKey } }` until the gate flow completes (D11). Reads are reactive through `storage.onChanged`; there are no broadcast messages, so UI never depends on the SW being awake.

Error codes: `INVALID_INPUT`, `PROTECTED_HOST`, `UNSUPPORTED_PATTERN`, `COOLING_OFF_ACTIVE`, `REASON_TOO_SHORT`, `DURATION_NOT_ALLOWED`, `FRICTION_REQUIRED`, `QUOTA_EXCEEDED`, `ENGINE_DEGRADED`, `INTERNAL`.

**External** (`runtime.onMessageExternal`): reject unless `sender.origin === "https://locked.innocloud.net"` and `sender.frameId === 0`; reject bodies over 4 KB; `z.discriminatedUnion("type", [...])` with `.strict()`; 20 messages/min/origin. Responses carry `protocol: 1` and never include URLs or hostnames unless `shareTopDomains` is on.

| type | request | response |
|---|---|---|
| `PING_EXTENSION` | `{ protocol:1 }` | `{ ok, version, protocol, incognitoAllowed }` |
| `GET_ANALYTICS_SUMMARY` | `{ protocol:1, range:"7d"\|"30d" }` | `{ ok, totals, hourlyBlocks, weekdayHour, overrideCategoryCounts, topDomains? }` |
| `OPEN_EXTENSION_DASHBOARD` | `{ protocol:1, route? }` | `{ ok }` (rate-limited to 1 per 10 s) |
| `PROPOSE_PRESET` | `{ protocol:1, presetId }` | `{ ok, pending:true }` (opens confirmation inside the extension) |

Threat model note: if the hub's JavaScript were compromised, the worst case is reading aggregate counts, opening the dashboard, and proposing a bundled preset that still needs an in-extension click. It cannot add, remove or weaken rules.

## 9. URL normalization and matching rules (summary; full table in tests U-URL-*)

Parse with WHATWG `URL`; lowercase; drop userinfo, port, fragment, trailing dot; `www.` is stripped from a pattern at entry and `includeSubdomains` set (so `www.reddit.com` becomes `reddit.com` + subdomains; users who want only `www.` choose exact host). IDN → punycode for storage and compilation, Unicode for display. IPv4/IPv6/`localhost` → exact host only. Single-label hosts (except `localhost`) and public suffixes are rejected by a generated guard. Wildcard grammar: `*.example.com` = subdomains only; `amazon.*` = any TLD; anything else is rejected. No user-entered regex anywhere. Path prefixes end at `/`, `?`, `#` or end of string and compare case-insensitively. Only `http:` and `https:` are ever matchable. Protected (never blockable, including by ancestor or wildcard): `locked.innocloud.net`, `innocloud.net`, `chromewebstore.google.com`, `chrome.google.com/webstore`, the extension's own origin.

## 10. Cloudflare deployment

`apps/web/wrangler.jsonc`:
```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "locked-web",
  "compatibility_date": "2026-12-16",
  "workers_dev": false,
  "preview_urls": false,
  "routes": [{ "pattern": "locked.innocloud.net", "custom_domain": true }],
  "assets": { "directory": "./dist", "not_found_handling": "single-page-application" }
}
```
No `main`, so no Worker runs; static asset requests are free and unlimited [V]. `not_found_handling` serves `/index.html` with 200 for unmatched paths [V]. Consequence (measured in S-05): a missing `.js` also returns `200 text/html`, so CI verifies every referenced asset exists (C-SPA-02), the client route table renders a noindex 404, and `/assets/*` is not marked `immutable` (D16).

`public/_headers` (100-rule and 2,000-char-line limits [V]; not applied to Worker-generated responses [V], irrelevant here):
```
/*
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()
  Cross-Origin-Opener-Policy: same-origin
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests
/assets/*
  Cache-Control: public, max-age=86400
```
`.assetsignore`: `*.map`, `.DS_Store`, `.vite/`. DNS: zone `innocloud.net` on Cloudflare, SSL Full (strict), Always Use HTTPS; the `custom_domain` route creates the record, so no hand-made CNAME may exist for the host.

Pipeline (`.github/workflows`): `ci.yml` on PR — `pnpm i --frozen-lockfile` → typecheck → lint/stylelint → vitest → build core/ui/extension/web → tooling audits (manifest, accent, copy, contrast) → Playwright (extension + hub against `wrangler dev`). `deploy-web.yml` on `main` after green CI — build web → `wrangler deploy` → post-deploy `curl` header checks (C-HDR-01..03, C-DNS-01). Secrets: `CLOUDFLARE_API_TOKEN` scoped to Workers Scripts edit + Workers Routes/DNS edit for the one zone, `CLOUDFLARE_ACCOUNT_ID`. `release-extension.yml` on tag — `wxt zip` artifact; Web Store upload stays manual in v1.

## 11. Stage 2 slices (vertical, each exits on its tests.json set)

| Slice | Scope |
|---|---|
| S0 | Monorepo scaffold, CI skeleton, tokens + contrast test, fonts subset, **spikes S-01..S-09** (results appended below) |
| S1 | core URL: normalize, patterns, guards, matcher, presets |
| S2 | core: schedule, allowance, override, stats, dnr compile, alarms, storage, protocol |
| S3 | extension engine: adapters, reconcile, navGuard, sweep, meter, incognito |
| S4 | popup (all states) |
| S5 | blocked.html gate |
| S6 | options dashboard, charts, journal, settings, onboarding |
| S7 | web hub, bridge, Cloudflare deploy |
| S8 | hardening: a11y sweep, perf budgets, update path, store assets |

## 12. Spike results (Slice 0, recorded 2026-12-16)

Environment: Chrome for Testing 158.0.8127.88 driven by Playwright 1.66 (real extension, `--headless=new`), local `wrangler dev` 4.174 (workerd), Node 22.23. Raw data: `repo/e2e/results/spikes.json`. Re-run with `pnpm spikes`.

| Spike | Status | Observed | Decision (ADR) |
|---|---|---|---|
| S-01 | **PASS** | `regexSubstitution` to `chrome-extension://<id>/blocked.html#\0` redirects. Hash held the exact original URL for typed URLs, link clicks and `window.open`, including `?q=a%20b&x=1`, percent-encoded unicode paths and a `#frag`. A prefix-only regex gave the same full URL. `http://evil@host/` slipped past the plain prefix form and was caught by the userinfo-aware form. | **Fallback A NOT activated.** Gate URL = `blocked.html#<original>`. Production regex form is D15. |
| S-02 | **PASS** | With WAR = `[blocked.html]`: link click, `window.open` and typed URL all reach the gate; gate script, CSS and the Geist font load. Control without WAR: typed URL works, but link click and `window.open` end on `chrome-error://chromewebdata/`. A web page can `fetch` `blocked.html` (200) but not `options.html`, `gate.js` or `manifest.json`. | WAR is required and exactly `blocked.html`. The one-file fingerprint is accepted (see S-03). |
| S-03 | **PASS (S3)** | With `use_dynamic_url: true`: redirect works on first run, after a browser restart, after `chrome.runtime.reload()` and after a version bump on the same profile (I-SW-04, `e2e/results/s3-s03.json`); Layer 2 navigation to the static URL works; a web page's `fetch` of `blocked.html` fails. | **Decision D24: ship dynamic.** |
| S-04 | **PASS** | `declarativeNetRequestWithHostAccess` + `<all_urls>` alone: redirect works and an `allow` rule at priority 100 beats the redirect at 50. Control with only `declarativeNetRequest` and no host permissions: the rule installs but never redirects. | Permission list in D6 stands. |
| S-05 | **PENDING_LIVE_DEPLOY** | Local `wrangler dev`: all `_headers` (HSTS, CSP exact, XFO, COOP, nosniff) applied on `/`, on SPA-fallback routes `/insights` and `/deep/link/x`, and `/_headers` returned SPA HTML (not served as a file). Listing `_headers` in `.assetsignore` did not drop headers locally. Side finding: `/assets/missing.js` returned `200 text/html`. | `.assetsignore` still must not list `_headers` (deploy behaviour unverified). D16 for caching. **Live check required:** `bash tooling/post-deploy-check.sh https://locked.innocloud.net` after the first deploy. |
| S-06 | **PASS** | 1,024 ASCII bytes accepted, 1,025 rejected: message "Alarm name size is 1025 bytes which exceeds the limit of 1024 bytes." Error class is `Error` (not `TypeError`) and arrives as a **rejected promise**, not a synchronous throw. Four-byte characters count in bytes (256 accepted, 257 rejected). `persistAcrossSessions` accepted and returned by `getAll()`. | `alarmsAdapter` must `await` and catch. Internal 128-byte budget unchanged. |
| S-07 | INFO | One-shots fired 2 ms (500 ms), 1 ms (2 s) and 2 ms (3 s `delayInMinutes: 0.05`) after their scheduled time; a 6 s periodic alarm fired every 6,001 to 6,002 ms. | Sub-30 s alarms work on Chrome 158. `alw:{setId}` may use the exact remaining time, clamped to >= 1 s. Periodic alarms stay >= 30 s by policy. |
| S-08 | **PASS** | Production Vite + React 19 + Tailwind v4 build served with `style-src 'self'`: zero violations; Tailwind classes, CSSOM writes, SVG presentation attributes, a keyframe animation and React's client-rendered `style` prop all applied. | The no-`style`-prop lint rule stays as policy (Andrew's watchpoint and a guard for SSR or `setAttribute`), but is not required by the CSP in a client-rendered app. |
| S-09 | **PASS** | 10 forced cold SW restarts (`stopAllWorkers`, woken by an alarm). 500 hosts compile to 162 rules, all `isRegexSupported`. No-op reconcile finished at p50 9.3 ms / p95 11.5 ms after SW start; first full apply 67.6 ms. | Budget (50 ms) met with room; matcher snapshot in `storage.session` is optional. Re-measure on CI hardware in S3. Capacity finding recorded as D14. |
| S-09 (S3 re-measure) | **PASS** | Real `reconcileLocked`, 500 hosts, 3 sets (100 dynamic rules after packing), 12 forced cold restarts each. Unchanged state: p50 26 ms / p95 33 ms (max 33). Full rebuild after wiping rules: p50 65 ms / p95 79 ms (max 79). Data: `e2e/results/s3-s09.json`. Headless Chrome 158 on the build container, not CI hardware. | Unchanged-state budget (50 ms) holds with the real engine (the Slice 0 probe measured 9 ms because it skipped state loading, validation and hashing). Matcher snapshot in session storage stays optional. |
| F-01 (S3) | **FINDING** | A `"spanning"` extension cannot load its own pages into the main frame of an incognito tab: opening `options.html`, `popup.html` or the gate in an incognito window yields `ERR_BLOCKED_BY_CLIENT`, with "Allow in Incognito" on and the extension active in both profiles. Documented at developer.chrome.com/docs/extensions/reference/manifest/incognito. | **D28 (decided: fail closed).** I-INC-02 passes on what is true: rules apply, the site never loads, engine-level incognito handling keeps no URL and counts stats. |
| H-01 (S3) | NOTE | Chrome 158 leaves a command-line-loaded unpacked extension DISABLED after `chrome.runtime.reload()` (`unsupportedDeveloperExtension`); the e2e harness re-enables it with `management.setEnabled`. Playwright keeps listing a stopped service worker and re-attaches the same object on restart, so the harness tracks cold state through CDP `ServiceWorker.workerVersionUpdated`. Playwright's `goBack` hangs on a bfcache restore; the tests drive `history.back()` from the page. | Harness behaviour only; no product change. |

| F-02 (S4-S6) | NOTE | Layout, state and form tests found three real bugs before they shipped: the first-run caption pushed the popup to 306 px (fixed: it replaces the footer metric); a gate countdown frozen because the clock skew was recomputed on every render (fixed: measured once per response); the test build used dev React, which double-ran `gate.open` (D34). | Fixed in the same batch; each has a test. |
| H-02 (S4-S6) | CLOSED (S7) | I-INC-01's second half (hub PING reports `incognitoAllowed`) is covered by `e2e/s7/bridge.test.ts`. | D39. |
| F-03 (S7-S8) | NOTE | Hardening found seven real defects before release: popup JS 130.6 KB over budget (D36); hub home CLS 0.169 (D37); hub e2e build shipped the React development bundle; engine never ran migrations (D35); 28 px segmented items, 40x24 switch and 18 px hub links under the 32 px target floor; the chart "View as table" focus ring clipped; 24-column chart tables overflowed at 960 and 720 px. | All fixed with a test that fails without the fix. |

Open items after S8: S-05 and C-DNS-01 live checks after the first deploy (`tooling/post-deploy-check.sh`); live Lighthouse and LCP on the Cloudflare edge; CI hardware re-measure of S-09; sync pull and a real v1 to v2 data migration (nothing needs one yet, D30 and D35); first Web Store upload (the hub's Add to Chrome link points at the store listing id).
