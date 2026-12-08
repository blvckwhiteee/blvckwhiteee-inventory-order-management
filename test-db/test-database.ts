import { existsSync } from 'node:fs';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

/**
 * Integration tests use their own database (TEST_DATABASE_URL) and TRUNCATE it,
 * so they must never fall back to the development DATABASE_URL.
 */
export const resolveTestDatabaseUrl = (): string => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Add it to .env (see .env.example), e.g. ' +
        'postgresql://admin:password@localhost:5455/inventory_test',
    );
  }
  if (url === process.env.DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL must point to a separate database, not DATABASE_URL');
  }
  return url;
};
