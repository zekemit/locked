import { defineConfig } from 'vitest/config';

/** Real-Chrome suite (Slice 3 onward). Needs `google-chrome` (Chrome for Testing) and builds the extension first. */
export default defineConfig({
  test: {
    name: 'e2e',
    include: ['s*/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['./global-setup.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    pool: 'forks',
    maxWorkers: 1,
    isolate: true,
  },
});
