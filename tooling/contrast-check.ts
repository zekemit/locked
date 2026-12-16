/** CLI: print the full contrast table for tokens.css and exit 1 on any failure. Same pairs as U-TOK-01. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluatePairs, parseTokens } from '../packages/core/src/index.ts';

const tokensPath = fileURLToPath(new URL('../packages/core/tokens/tokens.css', import.meta.url));
const themes = parseTokens(readFileSync(tokensPath, 'utf8'));
let failures = 0;
let total = 0;
for (const theme of ['light', 'dark'] as const) {
  const results = evaluatePairs(themes[theme]);
  console.log(`\n== ${theme} ==`);
  for (const r of results) {
    total++;
    if (!r.pass) failures++;
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.ratio.toFixed(2).padStart(5)} >= ${r.min}  ${r.label}`);
  }
}
console.log(`\n${total - failures}/${total} pairs pass`);
process.exit(failures === 0 ? 0 : 1);
