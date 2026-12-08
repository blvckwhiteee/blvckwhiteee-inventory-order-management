import { defineConfig } from 'vitest/config';

/**
 * Branch/line coverage of the critical logic with unit + In-Memory API tests
 * (`npm run test:coverage:all`, part of `make test`). Prisma repositories,
 * the Prisma client and the unit of work are excluded: they only run against
 * PostgreSQL and are covered by the integration tests (see spec-task3.md).
 */
export default defineConfig({
  test: {
    dir: 'test',
    coverage: {
      enabled: true,
      provider: 'v8',
      include: ['src/modules/**/*.ts', 'src/db/**/*.ts', 'src/app.ts'],
      exclude: [
        'src/db/seed.ts',
        'src/db/demo-data.ts',
        'src/index.ts',
        'src/**/*.prisma-repository.ts',
        'src/db/prisma.ts',
        'src/db/prisma-unit-of-work.ts',
      ],
      reporter: ['text-summary', 'html'],
      reportsDirectory: 'coverage',
      thresholds: { branches: 95, lines: 85 },
    },
  },
});
