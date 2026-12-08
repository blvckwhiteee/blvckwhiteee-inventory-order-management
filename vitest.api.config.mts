import { defineConfig } from 'vitest/config';

/** In-Memory API tests and module tests (test/ without test/unit/), used by `make mutation-api`. */
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['test/unit/**', 'node_modules/**'],
  },
});
