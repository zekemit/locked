import { describe, expect, it } from 'vitest';
import { PRESETS, getPreset } from '../src/presets.ts';
import { parsePattern } from '../src/url/parsePattern.ts';

describe('U-PRE-01 bundled presets', () => {
  it('ships Deep Work, Social Detox and News Fast', () => {
    expect(PRESETS.map((p) => p.id).sort()).toEqual(['deep-work', 'news-fast', 'social-detox']);
    expect(getPreset('deep-work')?.name).toBe('Deep Work');
    expect(getPreset('nope')).toBeUndefined();
  });
  it.each(PRESETS.map((p) => [p.id, p] as const))('%s: every pattern passes normalize and guards', (_id, preset) => {
    expect(preset.patterns.length).toBeGreaterThanOrEqual(5);
    const seen = new Set<string>();
    for (const input of preset.patterns) {
      const r = parsePattern(input);
      expect(r.ok, `${preset.id}: ${input}`).toBe(true);
      if (r.ok) {
        expect(r.value.pattern, `${input} is already canonical`).toBe(input);
        expect(seen.has(r.value.pattern), `duplicate ${input}`).toBe(false);
        seen.add(r.value.pattern);
      }
    }
  });
  it('none of the patterns is protected', () => {
    for (const p of PRESETS) for (const input of p.patterns) {
      const r = parsePattern(input);
      expect(!r.ok && r.error.code).not.toBe('PROTECTED_HOST');
    }
  });
  it('presets carry honest, hype-free copy and sane defaults', () => {
    for (const p of PRESETS) {
      expect(p.description.length).toBeGreaterThan(20);
      expect(p.description).not.toMatch(/revolutioni[sz]e|supercharge|unlock|game-chang|10x/i);
      expect(p.coolingOffSec).toBeGreaterThanOrEqual(10);
      expect(['always', 'schedule']).toContain(p.mode);
    }
  });
});
