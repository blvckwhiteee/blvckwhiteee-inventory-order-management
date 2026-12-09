/**
 * `npm run db:migrate:data`: non-blocking data backfill in small batches,
 * run manually after the release that can read both old and new data.
 * Never run on container start (adr/06).
 */
import { existsSync } from 'node:fs';
import { Client } from 'pg';
import { createLogger } from '../src/utils/logger';
import { backfillRequestHashes } from './lib/db-maintenance';

// Local runs read .env like prisma.config.ts; real env variables take precedence.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const logger = createLogger();

const main = async (): Promise<void> => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await backfillRequestHashes(client, logger);
  } finally {
    await client.end();
  }
};

main().catch((err: unknown) => {
  logger.fatal({ err }, 'data migration failed');
  process.exit(1);
});
