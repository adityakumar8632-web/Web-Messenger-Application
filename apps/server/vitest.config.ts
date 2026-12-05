import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['src/test/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    testTimeout: 15_000,
  },
});
