/** Replaced at build time by wxt.config.ts; `true` only for `wxt build --mode test`. */
declare const __LOCKED_TEST__: boolean;

declare module '*.css';
/** Test builds only: a newer stored-data schema (with a no-op migration from the one before) to exercise the update path. 0 = off. */
declare const __LOCKED_TEST_SCHEMA__: number;
