/**
 * Second mutation run (`make mutation-api`): modules that were tested only by
 * the API / module tests written in Task 2 (test/ without test/unit/).
 * Reports go to reports/mutation-api (ignored by git).
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.api.config.mts' },
  mutate: ['packages/inventory/src/inventory.service.ts', 'src/db/db-error-mapper.ts'],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: 'reports/mutation-api/mutation.html' },
  jsonReporter: { fileName: 'reports/mutation-api/mutation.json' },
  tempDirName: '.stryker-tmp',
  thresholds: { high: 95, low: 90, break: 90 },
};
