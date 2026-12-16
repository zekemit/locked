import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: new URL('../..', import.meta.url).pathname });

async function messages(code: string, filePath: string) {
  const [res] = await eslint.lintText(code, { filePath: new URL(`../../${filePath}`, import.meta.url).pathname });
  return (res?.messages ?? []).filter((m) => m.ruleId !== null).map((m) => `${m.ruleId}: ${m.message}`);
}

describe('architectural invariants enforced by ESLint', () => {
  it('core may not use chrome, react, DOM globals or sibling packages', async () => {
    expect((await messages("import React from 'react'; export const a = 1;", 'packages/core/src/x.ts')).join()).toMatch(/no-restricted-imports/);
    expect((await messages("import { x } from '@locked/ui'; export const a = x;", 'packages/core/src/x.ts')).join()).toMatch(/no-restricted-imports/);
    expect((await messages('export const a = chrome.runtime.id;', 'packages/core/src/x.ts')).join()).toMatch(/no-restricted-globals/);
    expect((await messages('export const a = document.title;', 'packages/core/src/x.ts')).join()).toMatch(/no-restricted-globals/);
    expect(await messages('export const a = 1;', 'packages/core/src/x.ts')).toEqual([]);
  });

  it('ui and web forbid the inline style prop (strict CSP)', async () => {
    const code = 'export const A = () => <div style={{ width: 1 }} />;';
    expect((await messages(code, 'packages/ui/src/A.tsx')).join()).toMatch(/No inline style prop/);
    expect((await messages(code, 'apps/web/src/A.tsx')).join()).toMatch(/No inline style prop/);
    expect(await messages('export const A = () => <div className="x" />;', 'packages/ui/src/A.tsx')).toEqual([]);
  });

  it('ui may not touch chrome', async () => {
    expect((await messages('export const a = chrome.tabs;', 'packages/ui/src/a.ts')).join()).toMatch(/no-restricted-globals/);
  });

  it('I-STO-02: only background.ts and storageAdapter.ts may write chrome.storage', async () => {
    const write = "export async function f() { await chrome.storage.local.set({ a: 1 }); }";
    expect((await messages(write, 'apps/extension/src/entrypoints/popup/App.tsx')).join()).toMatch(/Single-writer/);
    expect((await messages(write, 'apps/extension/src/engine/reconcile.ts')).join()).toMatch(/Single-writer/);
    expect(await messages(write, 'apps/extension/src/adapters/storageAdapter.ts')).toEqual([]);
    expect(await messages(write, 'apps/extension/src/entrypoints/background.ts')).toEqual([]);
  });

  it('U-ALM-01: alarms only through alarmsAdapter', async () => {
    const create = "export function f() { chrome.alarms.create('x', { when: 1 }); }";
    expect((await messages(create, 'apps/extension/src/engine/meter.ts')).join()).toMatch(/alarmsAdapter/);
    expect(await messages(create, 'apps/extension/src/adapters/alarmsAdapter.ts')).toEqual([]);
  });
});
