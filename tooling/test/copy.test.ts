import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../..', import.meta.url).pathname;
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    if (['node_modules', '.output', '.wxt', 'dist', '.git', 'results', 'test'].includes(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1').replace(/<!--[\s\S]*?-->/g, '');

const UI_DIRS = ['apps/extension/src/ui', 'apps/extension/src/entrypoints', 'packages/ui/src', 'apps/web/src', 'apps/web/index.html'];
const uiFiles = (): string[] =>
  UI_DIRS.flatMap((d) => {
    const abs = join(ROOT, d);
    return statSync(abs).isDirectory() ? walk(abs) : [abs];
  }).filter((p) => /\.(tsx?|html)$/.test(p));

const HYPE = /\b(sleek|seamless(ly)?|supercharg\w*|effortless(ly)?|revolutionary|blazing(ly)?|blazing-fast|cutting-edge|game-chang\w*|unleash\w*|magical|robust|best-in-class|world-class|next-gen(eration)?|state-of-the-art|ultimate|stunning|amazing|awesome|delightful|lightning-fast)\b/i;

describe('V-COPY-01 hype-free copy (script)', () => {
  it('no hype words in any UI string, page title or description', () => {
    const hits: string[] = [];
    for (const f of uiFiles()) {
      stripComments(readFileSync(f, 'utf8'))
        .split('\n')
        .forEach((line, i) => {
          const m = HYPE.exec(line);
          if (m) hits.push(`${relative(ROOT, f)}:${i + 1} "${m[0]}"`);
        });
    }
    const wxt = stripComments(readFileSync(join(ROOT, 'apps/extension/wxt.config.ts'), 'utf8'));
    if (HYPE.test(wxt)) hits.push('apps/extension/wxt.config.ts');
    expect(hits).toEqual([]);
  });

  const CUE = /\b(try|check|choose|pick|enter|wait|remove|delete|end|reload|update|open|turn|use|ask|start|fix|add|write|shorten|install|keep|give|type|make|allow|press|set)\b/i;
  /** Messages the person can see. Internal-only failures (migration, sync repair) are named here on purpose so a new message cannot slip in unnoticed. */
  const INTERNAL = [/^Migration from version/, /^No migration from version/, /^Sync data is incomplete/, /^Sync item /, /^This page is not allowed to talk to Locked\.$/, /^Wait for the countdown/, /^Wait \$\{/, /^This weakens a block/];
  it('every error a person can see says what to do next', () => {
    const src = [...walk(join(ROOT, 'packages/core/src')), ...walk(join(ROOT, 'apps/extension/src/engine'))].filter((p) => p.endsWith('.ts') && !p.includes('generated'));
    const found: string[] = [];
    for (const f of src) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\b(?:fail|errResponse|no)\('[A-Z_]+', *(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) found.push(m[2]!);
    }
    expect(found.length).toBeGreaterThan(30);
    const bad = found.filter((msg) => !INTERNAL.some((re) => re.test(msg)) && !CUE.test(msg));
    expect(bad).toEqual([]);
    for (const msg of found.filter((m) => !INTERNAL.some((re) => re.test(m)))) expect(msg, msg).toMatch(/[.!?]$/);
  });
});
