/**
 * Mutable switches for the real-Chrome test suite. Every read site is written `__LOCKED_TEST__ ? testState.x : default`,
 * so a production build keeps neither this object nor any code that reads it (I-MAN-01 greps for it).
 */
export const testState = {
  clockOffsetMs: 0,
  timeZone: null as string | null,
  poisonDnr: false,
};
