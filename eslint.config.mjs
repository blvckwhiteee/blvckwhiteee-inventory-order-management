import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**/*',
      'packages/*/dist/**/*',
      'node_modules/**/*',
      '.stryker-tmp/**/*',
      'reports/**/*',
      'coverage/**/*',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/inventory/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@prisma/*', 'prisma', 'fastify', 'fastify/*', 'pino', 'pg', 'node:*'],
              message:
                '@iom/inventory gets storage, framework and runtime services only through its ports (adr/08)',
            },
            {
              regex: '^\\.\\./',
              message:
                '@iom/inventory must not import anything outside packages/inventory/src (adr/07)',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['load/**/*.js'],
    languageOptions: {
      globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly', open: 'readonly' },
    },
  },
  {
    files: ['scripts/load.mjs', 'scripts/profile.mjs', 'scripts/explain.mjs', 'scripts/lib/*.mjs'],
    languageOptions: {
      globals: { fetch: 'readonly', URL: 'readonly' },
    },
  },
);
