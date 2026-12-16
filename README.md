# Locked

Minimal, local-first site blocker for Chrome (Manifest V3) with a Cloudflare-hosted companion at https://locked.innocloud.net.

Authoritative docs: `architecture.md`, `tests.json`, `stage1-blueprint.md` (one level up when this repo lives in the project files).

Workspaces: `packages/core` (pure TypeScript), `packages/ui` (React + SVG charts), `apps/extension` (WXT), `apps/web` (Vite, Cloudflare Workers Static Assets), `e2e` (Playwright spikes and end-to-end tests).

```
pnpm install --frozen-lockfile
pnpm check        # typecheck, eslint, stylelint, vitest, token audits
pnpm spikes       # Slice 0 platform spikes against real Chrome and wrangler dev
```
