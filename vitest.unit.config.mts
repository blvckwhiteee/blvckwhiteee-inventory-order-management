import { defineConfig } from 'vitest/config';

/** Unit tests only (used by Stryker so each mutant runs in milliseconds). */
export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
  },
});
