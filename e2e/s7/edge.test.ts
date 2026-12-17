import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DIST, HUB_LOCAL, WEB_DIR } from '../harness/hub.ts';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests";
const SECURITY = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': CSP,
} as const;

const get = (path: string) => fetch(`${HUB_LOCAL}${path}`);
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

describe('C-HDR-01 security headers on /', () => {
  it('HSTS (no preload), nosniff, X-Frame-Options, Referrer-Policy, Permissions-Policy, COOP and the exact CSP', async () => {
    const r = await get('/');
    expect(r.status).toBe(200);
    for (const [h, v] of Object.entries(SECURITY)) expect(r.headers.get(h), h).toBe(v);
    expect(r.headers.get('strict-transport-security')).not.toMatch(/preload/i);
    expect(r.headers.get('content-security-policy')).not.toMatch(/unsafe-inline|unsafe-eval/);
  });
});

describe('C-HDR-02 the same headers on SPA-fallback routes', () => {
  it('/insights, /presets and an unknown deep link carry identical security headers', async () => {
    for (const p of ['/insights', '/presets', '/privacy', '/deep/link/x']) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
      expect(r.headers.get('content-type'), p).toContain('text/html');
      for (const [h, v] of Object.entries(SECURITY)) expect(r.headers.get(h), `${p} ${h}`).toBe(v);
    }
  });
});

describe('C-HDR-03 cache policy', () => {
  it('hashed assets are public, max-age=86400 and not immutable; HTML always revalidates; a missing asset is documented to return 200 text/html', async () => {
    const html = await (await get('/')).text();
    const asset = /\/assets\/[^"']+\.js/.exec(html)?.[0];
    expect(asset).toBeTruthy();
    const a = await get(asset!);
    expect(a.status).toBe(200);
    expect(a.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(a.headers.get('cache-control')).not.toMatch(/immutable/);
    expect(a.headers.get('content-type')).toMatch(/javascript/);
    const idx = await get('/');
    // Cloudflare's default for HTML assets: always revalidate. Equivalent to no-cache, and it keeps /index.html out of every long cache.
    expect(idx.headers.get('cache-control')).toMatch(/max-age=0, must-revalidate|no-cache/);
    const missing = await get('/assets/definitely-missing.js');
    expect(missing.status).toBe(200);
    expect(missing.headers.get('content-type')).toContain('text/html');
  });
});

describe('C-CFG-01 wrangler.jsonc validity', () => {
  it('no main, workers_dev false, a custom_domain route, a compatibility date that is not in the future, and a dry run passes', () => {
    const raw = readFileSync(join(WEB_DIR, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const cfg = JSON.parse(raw) as Record<string, any>;
    expect(cfg.main).toBeUndefined();
    expect(cfg.workers_dev).toBe(false);
    expect(cfg.routes).toEqual([{ pattern: 'locked.innocloud.net', custom_domain: true }]);
    expect(cfg.assets).toEqual({ directory: './dist', not_found_handling: 'single-page-application' });
    expect(Date.parse(cfg.compatibility_date)).toBeLessThanOrEqual(Date.now());
    const out = spawnSync('npx', ['wrangler', 'deploy', '--dry-run', '--outdir', '/tmp/locked-wrangler-dry'], { cwd: WEB_DIR, encoding: 'utf8', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
    expect(out.status, `${out.stdout}\n${out.stderr}`).toBe(0);
    expect(out.stdout + out.stderr).toMatch(/dry-run: exiting now/i);
  });
});

describe('C-CFG-02 .assetsignore hygiene', () => {
  it('dist has no source maps or .DS_Store, and /_headers is not served as a file (D8)', async () => {
    const files = walk(DIST);
    expect(files.filter((f) => /\.map$|\.DS_Store$/.test(f))).toEqual([]);
    expect(readFileSync(join(DIST, '.assetsignore'), 'utf8').split('\n')).not.toContain('_headers');
    const r = await get('/_headers');
    expect(r.headers.get('content-type')).toContain('text/html');
    expect(await r.text()).not.toMatch(/Strict-Transport-Security/);
  });
});

describe('C-SPA-02 asset integrity', () => {
  it('every asset referenced by dist/index.html and by the built CSS exists in dist', () => {
    const html = readFileSync(join(DIST, 'index.html'), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="(\/[^"#?]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(3);
    for (const ref of refs) expect(existsSync(join(DIST, ref)), ref).toBe(true);
    const css = walk(join(DIST, 'assets')).filter((f) => f.endsWith('.css')).map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const m of css.matchAll(/url\(["']?(\/[^)"'?#]+)/g)) expect(existsSync(join(DIST, m[1]!)), m[1]).toBe(true);
    // Dynamic imports (the Insights chunk) are referenced from the main bundle.
    const js = walk(join(DIST, 'assets')).filter((f) => f.endsWith('.js'));
    const main = js.map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const m of main.matchAll(/["'`]\.\/([A-Za-z0-9_-]+\.js)["'`]/g)) expect(existsSync(join(DIST, 'assets', m[1]!)), m[1]).toBe(true);
    expect(existsSync(join(DIST, 'fonts/OFL.txt'))).toBe(true);
  });
});

describe('C-BRG-03 extension id config', () => {
  const build = (env: Record<string, string | undefined>) => {
    const e: NodeJS.ProcessEnv = { ...process.env, CI: '1' };
    delete e.VITE_EXTENSION_ID;
    Object.assign(e, env);
    return spawnSync('npx', ['vite', 'build', '--outDir', '/tmp/locked-web-idtest', '--emptyOutDir'], { cwd: WEB_DIR, encoding: 'utf8', env: e });
  };
  it('a production build fails when VITE_EXTENSION_ID is missing or malformed, and passes with a valid id', () => {
    const missing = build({});
    expect(missing.status).not.toBe(0);
    expect(missing.stdout + missing.stderr).toMatch(/VITE_EXTENSION_ID is missing/);
    const bad = build({ VITE_EXTENSION_ID: 'not-an-id' });
    expect(bad.status).not.toBe(0);
    expect(bad.stdout + bad.stderr).toMatch(/32 lowercase letters a-p/);
    const good = build({ VITE_EXTENSION_ID: 'a'.repeat(32) });
    expect(good.status, good.stderr).toBe(0);
  });
});

describe('C-DNS-01 live domain (pending live deploy)', () => {
  it('the verification script exists, is executable bash, and checks the redirect, proxying and workers.dev', () => {
    const p = resolve(import.meta.dirname, '../../tooling/post-deploy-check.sh');
    const src = readFileSync(p, 'utf8');
    expect(execFileSync('bash', ['-n', p]).length).toBe(0);
    for (const needle of ['http redirects', 'workers.dev', 'cf-ray', 'Strict-Transport-Security'.toLowerCase()]) expect(src.toLowerCase(), needle).toContain(needle.toLowerCase());
  });
});
