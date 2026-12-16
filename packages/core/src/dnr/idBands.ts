/** DNR rule id bands (architecture.md 4.1). Allocated only here. */
export const REDIRECT_BAND = { min: 10_000, max: 10_999 } as const;
export const ALLOW_BAND = { min: 20_000, max: 20_499 } as const;
/** 1-999 is for tests and probes; 30,000+ is reserved. */
export const RESERVED_LOW = { min: 1, max: 999 } as const;
export const RESERVED_HIGH_MIN = 30_000;

export function redirectId(index: number): number {
  const id = REDIRECT_BAND.min + index;
  if (!Number.isInteger(index) || index < 0 || id > REDIRECT_BAND.max) throw new RangeError(`redirect rule index ${index} is outside the band`);
  return id;
}

/** Lowest free id in the allow band, or null when all 500 slots are taken. */
export function allocateAllowId(used: Iterable<number>): number | null {
  const taken = new Set(used);
  for (let id = ALLOW_BAND.min; id <= ALLOW_BAND.max; id++) if (!taken.has(id)) return id;
  return null;
}
