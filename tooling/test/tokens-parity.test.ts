import { cpSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkTokensParity } from '../tokens-parity.ts';

const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));

describe('V-TOK-01 token single source', () => {
  it('the repository passes', () => {
    expect(checkTokensParity(repo)).toEqual([]);
  });

  function sandbox(): string {
    const dir = mkdtempSync(join(tmpdir(), 'locked-parity-'));
    for (const rel of ['packages/core/tokens', 'apps/extension/public/fonts', 'apps/web/public/fonts', 'apps/extension/src/ui/styles', 'apps/web/src/styles']) {
      mkdirSync(join(dir, rel), { recursive: true });
      cpSync(join(repo, rel), join(dir, rel), { recursive: true });
    }
    return dir;
  }

  it('red check: a redeclared token in an app stylesheet is reported', () => {
    const dir = sandbox();
    appendFileSync(join(dir, 'apps/web/src/styles/app.css'), '\n:root { --bg-canvas: #fff; }\n');
    const problems = checkTokensParity(dir);
    expect(problems.some((p) => p.includes('redeclares token --bg-canvas'))).toBe(true);
  });

  it('red check: a second tokens.css is reported', () => {
    const dir = sandbox();
    writeFileSync(join(dir, 'apps/extension/src/ui/styles/tokens.css'), readFileSync(join(repo, 'packages/core/tokens/tokens.css')));
    expect(checkTokensParity(dir).some((p) => p.includes('exactly one tokens.css'))).toBe(true);
  });

  it('red check: a missing import is reported', () => {
    const dir = sandbox();
    writeFileSync(join(dir, 'apps/web/src/styles/app.css'), '@import "tailwindcss";\n');
    expect(checkTokensParity(dir).some((p) => p.includes('must @import "@locked/core/tokens.css"'))).toBe(true);
  });
});
