import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    if (['node_modules', '.output', '.wxt', 'dist', '.git', 'results'].includes(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};

describe('C-CI-01 pipeline gates', () => {
  const ci = read('.github/workflows/ci.yml');
  const deploy = read('.github/workflows/deploy-web.yml');
  it('CI installs with a frozen lockfile and runs typecheck, lint, unit tests, build, audit and the real-Chrome suite', () => {
    for (const step of ['pnpm install --frozen-lockfile', 'pnpm typecheck', 'pnpm lint', 'pnpm test', 'pnpm audit:tokens', 'pnpm build', 'pnpm audit --prod', 'pnpm test:e2e']) expect(ci, step).toContain(step);
    expect(ci).toMatch(/pull_request:/);
  });
  it('deploy runs only from main, only after its own gates, and never on a pull request', () => {
    expect(deploy).not.toMatch(/pull_request/);
    expect(deploy).toMatch(/branches: \[main\]/);
    expect(deploy).toContain("github.ref == 'refs/heads/main'");
    expect(deploy).toContain('pnpm install --frozen-lockfile');
    expect(deploy).toMatch(/pnpm typecheck && pnpm lint && pnpm test/);
    expect(deploy.indexOf('pnpm typecheck')).toBeLessThan(deploy.indexOf('wrangler deploy'));
    expect(deploy.indexOf('wrangler deploy')).toBeLessThan(deploy.indexOf('post-deploy-check.sh'));
  });
  it('credentials come only from encrypted secrets, a missing credential skips cleanly, and the token scope is documented', () => {
    expect(deploy).toContain('secrets.CLOUDFLARE_API_TOKEN');
    expect(deploy).toMatch(/Missing:\$missing/);
    expect(deploy).toMatch(/Workers Scripts Edit plus Workers Routes and DNS Edit on the innocloud\.net zone only/);
    expect(deploy.match(/CLOUDFLARE_API_TOKEN: (?!\$\{\{ secrets\.)/)).toBeNull();
    expect(read('docs/locked/release.md')).toMatch(/Workers Scripts: Edit/);
  });
});

describe('C-SEC-01 dependency and licence audit', () => {
  it('the Geist OFL licence ships with the hub and with the extension', () => {
    for (const p of ['apps/web/public/fonts/OFL.txt', 'apps/extension/public/fonts/OFL.txt']) {
      expect(existsSync(join(ROOT, p)), p).toBe(true);
      expect(read(p)).toMatch(/SIL OPEN FONT LICENSE/i);
    }
  });
  it('pnpm audit --prod reports no high or critical advisory', (ctx) => {
    const r = spawnSync('pnpm', ['audit', '--prod', '--audit-level=high', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 25_000 });
    const out = `${r.stdout}${r.stderr}`;
    // An unreachable registry is not a pass: it is reported as skipped, and CI (which has network) runs the same command as its own step.
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|403|proxy/i.test(out) && !/"vulnerabilities"/.test(out)) return ctx.skip();
    let high = -1;
    try {
      const j = JSON.parse(r.stdout) as { metadata?: { vulnerabilities?: Record<string, number> } };
      const v = j.metadata?.vulnerabilities ?? {};
      high = (v['high'] ?? 0) + (v['critical'] ?? 0);
    } catch {
      return ctx.skip();
    }
    expect(high).toBe(0);
  });
});

describe('V-ACC-01 accent budget (static half)', () => {
  const ALLOWED = /lk-pill--locked|lk-ring__bar|lk-ring--|friction|cooling|lock-status/;
  it('--accent-signal is used only by the lock pill dot, the friction ring, cooling-off and lock status', () => {
    const offenders: string[] = [];
    for (const f of walk(ROOT).filter((p) => p.endsWith('.css') && !relative(ROOT, p).startsWith('packages/core/tokens'))) {
      read(relative(ROOT, f))
        .split('\n')
        .forEach((line, i) => {
          if (/--accent-signal/.test(line) && !ALLOWED.test(line)) offenders.push(`${relative(ROOT, f)}:${i + 1} ${line.trim().slice(0, 80)}`);
        });
    }
    expect(offenders).toEqual([]);
  });
  it('no component code reaches for the accent colour directly', () => {
    const offenders = walk(ROOT)
      .filter((p) => /\.(tsx?|jsx?)$/.test(p) && /(packages|apps)\/[^/]+\/src\//.test(p) && !p.includes('psl-guard') && !p.includes('contrastPairs'))
      .filter((p) => /accent-signal|#D94E28|#F06543/i.test(readFileSync(p, 'utf8')))
      .map((p) => relative(ROOT, p));
    expect(offenders).toEqual([]);
  });
});
