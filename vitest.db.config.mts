import { defineConfig } from 'vitest/config';

/** Integration tests on PostgreSQL (`npm run test:db`), isolated from `npm test`. */
export default defineConfig({
  test: {
    dir: 'test-db',
    globalSetup: ['test-db/global-setup.ts'],
    fileParallelism: false,
  },
});
