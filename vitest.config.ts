import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // integration suites share one database
    fileParallelism: false,
    testTimeout: 15000,
  },
});
