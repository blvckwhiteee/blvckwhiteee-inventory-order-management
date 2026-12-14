import { defineConfig } from 'vitest/config';
import { workspaceAlias } from './vitest.shared.mts';

/** In-Memory API tests and module tests (test/ without test/unit/), used by `make mutation-api`. */
export default defineConfig({
  resolve: { alias: workspaceAlias },
  test: {
    include: ['test/**/*.test.ts', 'packages/inventory/test/**/*.test.ts'],
    exclude: ['test/unit/**', 'node_modules/**'],
  },
});
