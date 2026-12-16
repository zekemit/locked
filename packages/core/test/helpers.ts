import type { BlockRule } from '../src/types.ts';

export const SET_A = 'setAAAAAAAAA';
export const SET_B = 'setBBBBBBBBB';

let n = 0;
export function mkRule(pattern: string, over: Partial<BlockRule> = {}): BlockRule {
  n += 1;
  return {
    id: `rule${String(n).padStart(8, '0')}`,
    setId: SET_A,
    pattern,
    matchType: 'domain',
    includeSubdomains: true,
    enabled: true,
    createdAt: 1_700_000_000_000,
    ...over,
  };
}
