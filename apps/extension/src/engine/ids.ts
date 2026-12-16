import type { EnvPort } from '../adapters/ports.ts';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

/** 12-character id from the 64-symbol alphabet (6 random bits each, no modulo bias). */
export function newId(env: Pick<EnvPort, 'randomBytes'>): string {
  const bytes = env.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) out += ALPHABET[(bytes[i] as number) & 63];
  return out;
}
