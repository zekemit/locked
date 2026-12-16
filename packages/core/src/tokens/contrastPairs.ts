import { contrast, over, parseColor, type Rgba, type ThemeName, type TokenMap } from './color.ts';

export const SURFACES = ['--bg-canvas', '--bg-surface', '--bg-subtle', '--bg-hover'] as const;

export interface PairResult {
  readonly kind: 'text' | 'non-text';
  readonly label: string;
  readonly ratio: number;
  readonly min: number;
  readonly pass: boolean;
}

function color(tokens: TokenMap, name: string): Rgba {
  const v = tokens[name];
  if (v === undefined) throw new Error(`Missing token ${name}`);
  return parseColor(v);
}

function surface(tokens: TokenMap, name: string): Rgba {
  const c = color(tokens, name);
  if (c.a !== 1) throw new Error(`Surface ${name} must be opaque`);
  return c;
}

/** Text tokens that must reach 4.5:1 on every opaque surface. */
export const TEXT_ON_SURFACES = [
  '--text-primary',
  '--text-secondary',
  '--text-tertiary',
  '--accent-signal-text',
  '--status-saved-text',
] as const;

/** Soft fills whose text token must also reach 4.5:1 on the fill composited over each surface. */
export const TEXT_ON_SOFT: ReadonlyArray<readonly [text: string, soft: string]> = [
  ['--accent-signal-text', '--accent-signal-soft'],
  ['--status-saved-text', '--status-saved-soft'],
];

/** Tokens that must be declared as text colors. Any `--text-*` or `*-text` token missing here fails U-TOK-01. */
export function textTokenNames(tokens: TokenMap): string[] {
  return Object.keys(tokens).filter(
    (n) => /^--text-(primary|secondary|tertiary)$/.test(n) || /-text$/.test(n),
  );
}

export function evaluatePairs(tokens: TokenMap): PairResult[] {
  const out: PairResult[] = [];
  const add = (kind: PairResult['kind'], label: string, ratio: number, min: number) =>
    out.push({ kind, label, ratio: Math.round(ratio * 100) / 100, min, pass: ratio >= min });

  for (const t of TEXT_ON_SURFACES) {
    for (const s of SURFACES) add('text', `${t} on ${s}`, contrast(color(tokens, t), surface(tokens, s)), 4.5);
  }
  for (const [t, soft] of TEXT_ON_SOFT) {
    for (const s of SURFACES) {
      const bg = over(color(tokens, soft), surface(tokens, s));
      add('text', `${t} on ${soft} over ${s}`, contrast(color(tokens, t), bg), 4.5);
    }
  }
  add('text', '--action-primary-fg on --action-primary-bg', contrast(color(tokens, '--action-primary-fg'), color(tokens, '--action-primary-bg')), 4.5);

  // Non-text: 3:1
  for (const s of ['--bg-canvas', '--bg-surface'] as const) {
    add('non-text', `--accent-signal ring on ${s}`, contrast(color(tokens, '--accent-signal'), surface(tokens, s)), 3);
  }
  for (const s of ['--bg-canvas', '--bg-surface', '--bg-subtle'] as const) {
    const border = over(color(tokens, '--border-control'), surface(tokens, s));
    add('non-text', `--border-control on ${s}`, contrast(border, surface(tokens, s)), 3);
  }
  for (const s of SURFACES) {
    add('non-text', `focus ring (--text-primary) on ${s}`, contrast(color(tokens, '--text-primary'), surface(tokens, s)), 3);
  }
  const heat5 = over(color(tokens, '--heat-5'), surface(tokens, '--bg-canvas'));
  add('non-text', '--heat-5 on --bg-canvas', contrast(heat5, surface(tokens, '--bg-canvas')), 3);
  return out;
}

export function evaluateTheme(theme: ThemeName, tokens: TokenMap): { theme: ThemeName; results: PairResult[] } {
  return { theme, results: evaluatePairs(tokens) };
}
