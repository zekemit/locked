/** V-TOK-01: tokens.css is the single source consumed by the extension and the web hub. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP = new Set(['node_modules', 'dist', '.output', '.wxt', '.wrangler', '.git', 'fixtures']);
const APPS = [
  { name: 'extension', dir: 'apps/extension', entry: 'apps/extension/src/ui/styles/app.css' },
  { name: 'web', dir: 'apps/web', entry: 'apps/web/src/styles/app.css' },
] as const;
const TOKENS_REL = 'packages/core/tokens/tokens.css';
const FONTS = ['Geist-Variable.latin.woff2', 'GeistMono-Variable.latin.woff2', 'OFL.txt'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

export function checkTokensParity(root: string): string[] {
  const problems: string[] = [];
  const tokensPath = join(root, TOKENS_REL);
  if (!existsSync(tokensPath)) return [`missing ${TOKENS_REL}`];
  const files = walk(root);
  const css = files.filter((f) => f.endsWith('.css'));

  const tokenFiles = css.filter((f) => f.endsWith('tokens.css'));
  if (tokenFiles.length !== 1 || resolve(tokenFiles[0] as string) !== resolve(tokensPath)) {
    problems.push(`expected exactly one tokens.css at ${TOKENS_REL}, found: ${tokenFiles.map((f) => relative(root, f)).join(', ') || 'none'}`);
  }

  const names = [...readFileSync(tokensPath, 'utf8').matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1] as string);
  const tokenSet = new Set(names);
  for (const f of css) {
    if (resolve(f) === resolve(tokensPath)) continue;
    const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/(--[a-z0-9-]+)\s*:/gi)) {
      if (tokenSet.has(m[1] as string)) problems.push(`${relative(root, f)} redeclares token ${m[1]} (single source rule)`);
    }
  }

  const real = realpathSync(tokensPath);
  for (const app of APPS) {
    const entry = join(root, app.entry);
    if (!existsSync(entry)) { problems.push(`${app.name}: missing stylesheet entry ${app.entry}`); continue; }
    const text = readFileSync(entry, 'utf8');
    for (const spec of ['@locked/core/tokens.css', '@locked/core/fonts.css']) {
      if (!new RegExp(`@import\\s+["']${spec.replace(/[./]/g, '\\$&')}["']`).test(text)) problems.push(`${app.name}: ${app.entry} must @import "${spec}"`);
    }
    const linked = join(root, app.dir, 'node_modules/@locked/core/tokens/tokens.css');
    if (!existsSync(linked)) problems.push(`${app.name}: @locked/core is not linked (run pnpm install)`);
    else if (realpathSync(linked) !== real) problems.push(`${app.name}: @locked/core/tokens.css resolves to a different file`);
  }

  for (const f of FONTS) {
    const a = join(root, 'apps/extension/public/fonts', f);
    const b = join(root, 'apps/web/public/fonts', f);
    if (!existsSync(a) || !existsSync(b)) problems.push(`font asset missing in extension or web: ${f}`);
    else if (sha(a) !== sha(b)) problems.push(`font asset differs between extension and web: ${f}`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const problems = checkTokensParity(root);
  if (problems.length) {
    console.error(problems.map((p) => `FAIL ${p}`).join('\n'));
    process.exit(1);
  }
  console.log('tokens parity OK: one tokens.css, both apps import it, fonts identical');
}
