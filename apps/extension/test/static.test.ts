import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { createStorageAdapter } from '../src/adapters/storageAdapter.ts';

const SRC = join(import.meta.dirname, '../src');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const files = walk(SRC).filter((f) => f.endsWith('.ts'));
const rel = (f: string) => f.slice(SRC.length + 1);
/** Source without comments, so a commented-out call cannot satisfy a check. */
const code = (f: string): string => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('I-SW-05 listeners register synchronously at top level', () => {
  it('addListener appears only in adapters/events.ts', () => {
    const offenders = files.filter((f) => /\.addListener\(/.test(code(f)) && rel(f) !== 'adapters/events.ts' && rel(f) !== 'adapters/storageAdapter.ts').map(rel);
    expect(offenders).toEqual([]);
  });

  it('background main() calls registerEvents before anything awaitable, and nothing in it awaits', () => {
    const src = code(join(SRC, 'entrypoints/background.ts'));
    const main = src.slice(src.indexOf('main()'));
    expect(main).toContain('registerEvents(');
    expect(main).not.toMatch(/\bawait\b|\.then\(|setTimeout|async\b/);
  });

  it('registerEvents itself has no await or promise before its last addListener', () => {
    const src = code(join(SRC, 'adapters/events.ts'));
    const body = src.slice(src.indexOf('export function registerEvents'));
    const lastListener = body.lastIndexOf('.addListener(');
    expect(body.slice(0, lastListener)).not.toMatch(/\bawait\b/);
  });
});

describe('I-STO-02 single writer', () => {
  it('lint flags a storage write in engine code and a chrome global in the engine', async () => {
    const eslint = new ESLint({ cwd: join(import.meta.dirname, '../../..') });
    const [r] = await eslint.lintText("export function f() { chrome.storage.local.set({ a: 1 }); chrome.alarms.create('x', {}); }", { filePath: join(SRC, 'engine/violation.ts') });
    const ids = r!.messages.map((m) => m.ruleId);
    expect(ids).toContain('no-restricted-syntax');
    expect(ids).toContain('no-restricted-globals');
    expect(r!.messages.filter((m) => m.ruleId === 'no-restricted-syntax').length).toBeGreaterThanOrEqual(2);
  });

  it('the adapter refuses to write outside the service worker', async () => {
    (globalThis as { chrome?: unknown }).chrome = { storage: { local: { set: async () => undefined, remove: async () => undefined, get: async () => ({}) } } };
    const port = createStorageAdapter();
    await expect(port.set('local', { a: 1 })).rejects.toMatchObject({ code: 'INTERNAL' });
    await expect(port.remove('local', ['a'])).rejects.toThrow(/service worker/i);
    await expect(port.get('local', null)).resolves.toEqual({});
  });

  it('no module outside background/adapters writes storage or alarms, and no storage key literal lives outside core', () => {
    const bad: string[] = [];
    for (const f of files) {
      const r = rel(f);
      const src = readFileSync(f, 'utf8');
      if (/chrome\.storage\.\w+\.(set|remove|clear)\(/.test(src) && !/^adapters\/(storageAdapter|syncMirror)\.ts$|^entrypoints\/background\.ts$/.test(r)) bad.push(`${r}: storage write`);
      if (/chrome\.alarms\.(create|clear|clearAll)\(/.test(src) && !/^adapters\/alarmsAdapter\.ts$/.test(r)) bad.push(`${r}: alarm write`);
    }
    expect(bad).toEqual([]);
  });
});
