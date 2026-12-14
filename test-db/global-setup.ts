import { createDatabaseIfMissing, migrateDatabase } from '../scripts/lib/database';
import { resolveTestDatabaseUrl } from './test-database';

export default async function setup(): Promise<void> {
  const testDatabaseUrl = resolveTestDatabaseUrl();
  await createDatabaseIfMissing(testDatabaseUrl);
  migrateDatabase(testDatabaseUrl);
}
