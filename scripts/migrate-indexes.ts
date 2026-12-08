/**
 * `npm run db:migrate:indexes`: builds heavy indexes CONCURRENTLY (no write
 * lock) before the release whose schema migration declares them. Never run
 * on container start: on a big table it would exceed the platform start
 * timeout and cause a restart loop (adr/06).
 */
import { existsSync } from 'node:fs';
import { Client } from 'pg';
import { createLogger } from '../src/utils/logger';
import { ensureConcurrentIndexes } from './lib/db-maintenance';

// Local runs read .env like prisma.config.ts; real env variables take precedence.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const logger = createLogger();

const main = async (): Promise<void> => {
  // Own connection without the app's statement_timeout: index builds may take minutes.
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const outcomes = await ensureConcurrentIndexes(client, logger);
    logger.info({ outcomes }, 'index migrations finished');
  } finally {
    await client.end();
  }
};

main().catch((err: unknown) => {
  logger.fatal({ err }, 'index migrations failed');
  process.exit(1);
});
