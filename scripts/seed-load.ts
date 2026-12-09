import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { createLogger } from '../src/utils/logger';
import { createDatabaseIfMissing, databaseNameOf, migrateDatabase } from './lib/database';
import {
  DEFAULT_LOAD_SIZE,
  readLoadFixtures,
  seedLoadDataset,
  type LoadDatasetSize,
} from './lib/load-dataset';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const logger = createLogger();
const FIXTURES_PATH = join('reports', 'load', 'fixtures.json');

const resolveLoadDatabaseUrl = (): string => {
  const url = process.env.LOAD_DATABASE_URL;
  if (!url) {
    throw new Error('LOAD_DATABASE_URL is not set (see .env.example)');
  }
  if (url === process.env.DATABASE_URL || !databaseNameOf(url).endsWith('_load')) {
    throw new Error(
      'LOAD_DATABASE_URL must point to a separate database whose name ends with _load',
    );
  }
  return url;
};

const positiveInt = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

const readSize = (): LoadDatasetSize => ({
  customers: positiveInt('LOAD_CUSTOMERS', DEFAULT_LOAD_SIZE.customers),
  staff: positiveInt('LOAD_STAFF', DEFAULT_LOAD_SIZE.staff),
  items: positiveInt('LOAD_ITEMS', DEFAULT_LOAD_SIZE.items),
  orders: positiveInt('LOAD_ORDERS', DEFAULT_LOAD_SIZE.orders),
});

const main = async (): Promise<void> => {
  const databaseUrl = resolveLoadDatabaseUrl();
  await createDatabaseIfMissing(databaseUrl);
  migrateDatabase(databaseUrl);

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const size = readSize();
    const startedAt = performance.now();
    const counts = await seedLoadDataset(client, size);
    const fixtures = await readLoadFixtures(client);
    mkdirSync(join('reports', 'load'), { recursive: true });
    writeFileSync(FIXTURES_PATH, JSON.stringify(fixtures));
    logger.info(
      {
        database: databaseNameOf(databaseUrl),
        size,
        counts,
        durationMs: Math.round(performance.now() - startedAt),
        fixtures: FIXTURES_PATH,
      },
      'load dataset ready',
    );
  } finally {
    await client.end();
  }
};

main().catch((err: unknown) => {
  logger.fatal({ err }, 'load dataset failed');
  process.exit(1);
});
