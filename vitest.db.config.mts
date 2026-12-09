import { defineConfig } from 'vitest/config';
import { workspaceAlias } from './vitest.shared.mts';

/** Integration tests on PostgreSQL (`npm run test:db`), isolated from `npm test`. */
export default defineConfig({
  resolve: { alias: workspaceAlias },
  test: {
    dir: 'test-db',
    globalSetup: ['test-db/global-setup.ts'],
    fileParallelism: false,
  },
});
