#!/usr/bin/env bash
# Post-deploy sign-off for the live edge (PENDING_LIVE_DEPLOY items: C-HDR-01..03, C-DNS-01, S-05 live half).
# Usage: tooling/post-deploy-check.sh https://locked.innocloud.net [locked-web.<subdomain>.workers.dev]
set -euo pipefail
BASE="${1:?base url}"
fail=0
need() { # path header-regex description
  local h; h="$(curl -sS -I "$BASE$1")"
  if ! grep -Eqi "$2" <<<"$h"; then echo "FAIL $1: $3"; fail=1; else echo "ok   $1: $3"; fi
}
for p in / /insights /presets; do
  need "$p" '^strict-transport-security: max-age=31536000; includesubdomains\r?$' 'HSTS (no preload)'
  need "$p" '^x-content-type-options: nosniff' 'nosniff'
  need "$p" '^x-frame-options: DENY' 'X-Frame-Options'
  need "$p" "^content-security-policy: default-src 'self'; script-src 'self'; style-src 'self'" 'CSP'
  need "$p" '^cross-origin-opener-policy: same-origin' 'COOP'
done
if curl -sS -I "$BASE/" | grep -Eqi '^strict-transport-security:.*preload'; then echo "FAIL HSTS must not contain preload"; fail=1; fi
code="$(curl -sS -o /dev/null -w '%{http_code}' "http://${BASE#https://}/")"; [[ "$code" == 30* ]] && echo "ok   http redirects ($code)" || { echo "FAIL http->https redirect (got $code)"; fail=1; }
body="$(curl -sS "$BASE/_headers" | head -c 200)"; grep -qi 'Strict-Transport-Security' <<<"$body" && { echo "FAIL /_headers is publicly served"; fail=1; } || echo "ok   /_headers not served as a file"
# C-DNS-01: proxied through Cloudflare, TLS valid (curl fails on a bad certificate), and the workers.dev hostname must not serve the hub.
h="$(curl -sS -I "$BASE/")"
grep -Eqi '^cf-ray:' <<<"$h" && echo "ok   proxied by Cloudflare (cf-ray present)" || { echo "FAIL not proxied (no cf-ray header)"; fail=1; }
# Pass the account's workers.dev host as the second argument (locked-web.<your-subdomain>.workers.dev); without it this one check is reported as skipped.
if [[ -n "${2:-}" ]]; then
  if curl -sS -m 10 -o /dev/null -w '%{http_code}' "https://$2/" 2>/dev/null | grep -Eq '^(200|301|302)$'; then echo "FAIL workers.dev hostname is serving (workers_dev must be false)"; fail=1; else echo "ok   workers.dev hostname is not serving"; fi
else
  echo "skip workers.dev check (pass locked-web.<subdomain>.workers.dev as the second argument)"
fi
exit $fail
