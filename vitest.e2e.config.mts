import { defineConfig } from 'vitest/config';
import { workspaceAlias } from './vitest.shared.mts';

/** End-to-end tests over a real API process and real HTTP (`npm run test:e2e`). */
export default defineConfig({
  resolve: { alias: workspaceAlias },
  test: {
    dir: 'test-e2e',
    globalSetup: ['test-e2e/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
