import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTokens, evaluatePairs, textTokenNames, TEXT_ON_SURFACES, TEXT_ON_SOFT, contrast, parseColor } from '../src/index.ts';

const css = readFileSync(new URL('../tokens/tokens.css', import.meta.url), 'utf8');
const themes = parseTokens(css);

describe('U-TOK-01 tokens.css contrast (WCAG 2.2 AA)', () => {
  for (const theme of ['light', 'dark'] as const) {
    describe(theme, () => {
      const tokens = themes[theme];
      const results = evaluatePairs(tokens);

      it('has text pairs and non-text pairs evaluated', () => {
        expect(results.filter((r) => r.kind === 'text').length).toBe(29);
        expect(results.filter((r) => r.kind === 'non-text').length).toBe(10);
      });

      it.each(results.map((r) => [r.label, r] as const))('%s', (_label, r) => {
        expect(r.ratio, `${r.label} = ${r.ratio}:1, needs ${r.min}:1`).toBeGreaterThanOrEqual(r.min);
      });

      it('covers every declared text token (no text token escapes the gate)', () => {
        const covered = new Set<string>([...TEXT_ON_SURFACES, ...TEXT_ON_SOFT.map(([t]) => t)]);
        const uncovered = textTokenNames(tokens).filter((n) => !covered.has(n));
        expect(uncovered).toEqual([]);
      });
    });
  }

  it('dark theme overrides every color that light defines (no light value leaks into dark)', () => {
    const darkBlock = css.slice(css.indexOf('[data-theme="dark"]'));
    const colorTokens = Object.entries(themes.light)
      .filter(([, v]) => /^(#|rgba?\()/.test(v))
      .map(([k]) => k);
    const missing = colorTokens.filter((k) => !darkBlock.includes(`${k}:`));
    expect(missing).toEqual([]);
  });

  it('red check: the published (uncorrected) tertiary text token would fail', () => {
    const published = contrast(parseColor('#8E8E98'), parseColor('#FAF9F7'));
    expect(published).toBeLessThan(4.5);
  });
});
