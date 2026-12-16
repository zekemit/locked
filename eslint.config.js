import tseslint from 'typescript-eslint';

const BANNED_GLOBALS_PURE = ['chrome', 'browser', 'window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'location'];
const asGlobals = (names) => names.map((name) => ({ name, message: `Not allowed here: this layer must stay free of ${name}.` }));

/** `chrome.storage.<area>.set|remove|clear(...)` */
const STORAGE_WRITE =
  "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(set|remove|clear|setAccessLevel)$/][callee.object.type='MemberExpression'][callee.object.object.type='MemberExpression'][callee.object.object.property.name='storage']";
/** `chrome.alarms.create|clear|clearAll(...)` */
const ALARM_WRITE =
  "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(create|clear|clearAll)$/][callee.object.type='MemberExpression'][callee.object.property.name='alarms']";
/** React inline style attribute (strict CSP forbids relying on it; drive geometry with SVG attributes or classes). */
const JSX_STYLE = "JSXAttribute[name.name='style']";

const noInlineStyle = { selector: JSX_STYLE, message: 'No inline style prop. Use SVG presentation attributes or stylesheet classes (CSP style-src self, D7).' };

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.output/**', '**/.wxt/**', '**/.wrangler/**', '**/node_modules/**', 'e2e/spikes/**/ext-*/**', 'e2e/results/**', '**/*.generated.ts'] },
  ...tseslint.configs.recommended,
  {
    // Spike and e2e harness code inspects untyped browser results.
    files: ['e2e/**/*.{ts,mts,tsx}'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    // Pure core: zero chrome, React, DOM, sibling packages.
    files: ['packages/core/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': ['error', ...asGlobals(BANNED_GLOBALS_PURE)],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react/*', 'react-dom', 'react-dom/*', 'wxt', 'wxt/*', '@types/chrome', '@locked/*', 'node:*'], message: 'packages/core must not import React, WXT, chrome typings, Node built-ins or sibling packages.' },
          ],
        },
      ],
    },
  },
  {
    // UI package: no chrome, no apps.
    files: ['packages/ui/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': ['error', ...asGlobals(['chrome', 'browser'])],
      'no-restricted-imports': ['error', { patterns: [{ group: ['wxt', 'wxt/*', '@types/chrome', '@locked/extension', '@locked/web'], message: 'packages/ui must not depend on apps, WXT or chrome typings.' }] }],
      'no-restricted-syntax': ['error', noInlineStyle],
    },
  },
  {
    // Web hub: strict CSP forbids inline style attributes; no chrome except the bridge client.
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', noInlineStyle],
    },
  },
  {
    // Extension: single writer. Only background.ts and the adapters may write storage or alarms.
    files: ['apps/extension/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: STORAGE_WRITE, message: 'Single-writer rule (I-STO-02): UI and engine code dispatch commands; only background.ts and adapters/storageAdapter.ts may write chrome.storage.' },
        { selector: ALARM_WRITE, message: 'Alarms are created only through adapters/alarmsAdapter.ts using alarmName() (U-ALM-01).' },
        noInlineStyle,
      ],
      'no-restricted-imports': ['error', { patterns: [{ group: ['wxt/utils/storage', 'wxt/storage'], message: 'Use adapters/storageAdapter.ts.' }] }],
    },
  },
  {
    // Engine: ports only. No chrome global, so the whole engine runs against fakes in Vitest.
    files: ['apps/extension/src/engine/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', ...asGlobals(['chrome', 'browser', 'window', 'document'])],
    },
  },
  {
    files: ['apps/extension/src/entrypoints/background.ts', 'apps/extension/src/adapters/storageAdapter.ts', 'apps/extension/src/adapters/syncMirror.ts'],
    rules: { 'no-restricted-syntax': ['error', ALARM_WRITE_ONLY()], 'no-restricted-imports': 'off' },
  },
  {
    files: ['apps/extension/src/adapters/alarmsAdapter.ts', 'apps/extension/src/adapters/testHooks.ts'],
    rules: { 'no-restricted-syntax': ['error', STORAGE_ONLY()] },
  },
);

function ALARM_WRITE_ONLY() {
  return { selector: ALARM_WRITE, message: 'Alarms are created only through adapters/alarmsAdapter.ts using alarmName() (U-ALM-01).' };
}
function STORAGE_ONLY() {
  return { selector: STORAGE_WRITE, message: 'Only background.ts and adapters/storageAdapter.ts may write chrome.storage.' };
}
