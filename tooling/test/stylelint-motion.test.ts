import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import config from '../../stylelint.config.js';

async function lint(code: string) {
  const out = await stylelint.lint({ code, config: { ...config, ignoreFiles: [] }, configBasedir: new URL('../..', import.meta.url).pathname });
  return out.results[0]?.warnings.map((w) => w.text) ?? [];
}

describe('V-MOT-03 motion tokens and compositor-only motion', () => {
  it('accepts token-only transitions on transform and opacity', async () => {
    const w = await lint('.a { transition: transform var(--dur-2) var(--ease-out), opacity var(--dur-1) var(--ease-in-out); }');
    expect(w).toEqual([]);
  });
  it('accepts zero durations and var() timing properties', async () => {
    expect(await lint('.a { transition-duration: 0s; animation-duration: var(--dur-4); animation-timing-function: var(--ease-progress); }')).toEqual([]);
  });
  it('accepts compositor-only keyframes', async () => {
    expect(await lint('@keyframes breathe { from { transform: scale(1); } to { transform: scale(1.02); opacity: 1; } }')).toEqual([]);
  });

  it.each([
    ['bare ease', '.a { transition: transform 0s ease; }', /Bare easing "ease"/],
    ['ease-in-out keyword', '.a { transition-timing-function: ease-in-out; }', /Bare easing "ease-in-out"/],
    ['linear keyword', '.a { animation-timing-function: linear; }', /Bare easing "linear"/],
    ['cubic-bezier literal', '.a { transition-timing-function: cubic-bezier(.1,.2,.3,.4); }', /Bare easing/],
    ['raw ms', '.a { transition: opacity 150ms var(--ease-out); }', /Raw duration "150ms"/],
    ['raw seconds', '.a { animation-duration: 2s; }', /Raw duration "2s"/],
    ['transition all', '.a { transition: all var(--dur-2) var(--ease-out); }', /"all" is banned/],
    ['layout property transition', '.a { transition: width var(--dur-2) var(--ease-out); }', /"width".*not compositor-only/],
    ['color transition', '.a { transition-property: background-color; }', /"background-color".*not compositor-only/],
    ['layout keyframes', '@keyframes grow { from { height: 0; } to { height: 10px; } }', /"height" in @keyframes grow/],
  ])('rejects %s', async (_name, css, expected) => {
    const w = await lint(css);
    expect(w.length).toBeGreaterThan(0);
    expect(w.join('\n')).toMatch(expected);
  });
});
