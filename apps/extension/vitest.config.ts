import { defineConfig } from 'vitest/config';
export default defineConfig({
  define: { __LOCKED_TEST__: 'true' },
  test: { name: 'extension', include: ['test/**/*.test.ts'], environment: 'node' },
});
