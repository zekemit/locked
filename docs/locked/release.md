# Locked: release and deploy checklist

Everything below is done by the owner. None of it needs a change to the code.

## 1. Load the built extension in Chrome (no store needed)

1. `pnpm install --frozen-lockfile`
2. `pnpm --filter @locked/extension build` (production build: no dev key, no `localhost` in `externally_connectable`).
3. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, pick `apps/extension/.output/chrome-mv3`.
4. Copy the extension id shown on the card. An unpacked build gets a path-based id. Only the Chrome Web Store id is permanent (step 3).
5. Optional: on the card choose Details, then turn on **Allow in Incognito**. Without it, blocked sites in private windows show Chrome's own error page, not the gate.

## 2. GitHub: secrets and variables for the deploy

Repository, Settings, Secrets and variables, Actions.

| Kind | Name | Value |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | An API token with exactly these permissions: **Workers Scripts: Edit** (account) and **Workers Routes: Edit** plus **DNS: Edit** (zone `innocloud.net` only). Nothing else. |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | The account id from the Cloudflare dashboard, Workers & Pages overview. |
| Variable | `EXTENSION_ID` | The extension id the hub should talk to (32 letters a to p). A production hub build fails without it. |

Also create a GitHub environment named `production` (Settings, Environments). Add a required reviewer if you want a manual approval before every deploy.

Until all three exist, `deploy-web` ends green with "Deploy skipped. Missing: ..." in the run summary. Nothing is deployed and nothing fails.

## 3. Chrome Web Store id (one time)

1. Zip the production build: `pnpm --filter @locked/extension zip` (output in `apps/extension/.output`).
2. Upload it as a new item in the Chrome Web Store developer dashboard. The store assigns the permanent id.
3. Set the `EXTENSION_ID` variable to that id, then re-run `deploy-web` (Actions, deploy-web, Run workflow). The hub's "Add to Chrome" link is `https://chromewebstore.google.com/detail/<id>`.

## 4. Cloudflare: first deploy of https://locked.innocloud.net

1. The zone `innocloud.net` is on Cloudflare. SSL/TLS mode **Full (strict)**, **Always Use HTTPS** on.
2. No hand-made DNS record may exist for `locked`. The `custom_domain` route creates the proxied record.
3. Push to `main` (or run `deploy-web` by hand). The workflow runs typecheck, lint and tests, builds the hub with `VITE_EXTENSION_ID`, runs `wrangler deploy`, then the live checks below.

Local equivalent, from `apps/web`: `VITE_EXTENSION_ID=<id> pnpm build && CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... pnpm exec wrangler deploy`.

## 5. Live verification (S-05, C-DNS-01, live C-HDR-01..03)

```bash
bash tooling/post-deploy-check.sh https://locked.innocloud.net locked-web.<your-subdomain>.workers.dev
```

It checks, on `/`, `/insights` and `/presets`: HSTS (no `preload`), nosniff, X-Frame-Options, the CSP, COOP; that `http://` redirects to `https://`; that `/_headers` is not served as a file; that the response is proxied (`cf-ray`); and that the `workers.dev` host does not serve. Without the second argument the `workers.dev` check is reported as skipped.

Then open the site once in Chrome with the extension installed and confirm the Extension panel says **Installed**.

## 6. Rolling back

`wrangler rollback` from `apps/web`, or re-run `deploy-web` on an earlier commit. `/assets/*` is cached for 24 hours without `immutable`, so a rollback is picked up the same day (D16).
