import { defineConfig } from 'vitest/config';
import { workspaceAlias } from './vitest.shared.mts';

/** Unit tests only (used by Stryker so each mutant runs in milliseconds). */
export default defineConfig({
  resolve: { alias: workspaceAlias },
  test: {
    include: ['test/unit/**/*.test.ts'],
  },
});
