import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { name: 'tooling', include: ['test/**/*.test.ts'], environment: 'node', testTimeout: 30000 },
});
