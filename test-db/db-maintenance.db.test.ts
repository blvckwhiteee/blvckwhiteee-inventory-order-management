import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { requestFingerprint } from '../src/modules/orders/orders.service';
import { createLogger } from '../src/utils/logger';
import { backfillRequestHashes, ensureConcurrentIndexes } from '../scripts/lib/db-maintenance';
import { USER_A } from '../test/helpers';
import { createUser, prisma, resetDatabase } from './db-helpers';
import { resolveTestDatabaseUrl } from './test-database';

const logger = createLogger({ level: 'silent' });

describe('DB maintenance scripts (db:migrate:indexes, db:migrate:data) on PostgreSQL', () => {
  const client = new Client({ connectionString: resolveTestDatabaseUrl() });

  beforeAll(async () => {
    await client.connect();
  });

  beforeEach(async () => {
    await resetDatabase();
    await createUser(USER_A);
  });

  afterAll(async () => {
    await client.end();
    await prisma.$disconnect();
  });

  const indexIsValid = async (name: string) =>
    (
      await client.query<{ valid: boolean }>(
        'SELECT i.indisvalid AS valid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = $1',
        [name],
      )
    ).rows[0]?.valid;

  it('builds a missing index concurrently and skips it once it is valid', async () => {
    await client.query('DROP INDEX IF EXISTS "OrderItem_inventoryId_idx"');
    expect(await indexIsValid('OrderItem_inventoryId_idx')).toBeUndefined();

    const first = await ensureConcurrentIndexes(client, logger);
    const second = await ensureConcurrentIndexes(client, logger);

    expect(first).toEqual({ OrderItem_inventoryId_idx: 'created' });
    expect(second).toEqual({ OrderItem_inventoryId_idx: 'already-valid' });
    expect(await indexIsValid('OrderItem_inventoryId_idx')).toBe(true);
  });

  it('backfills requestHash of pre-migration orders from their items, idempotently', async () => {
    const [bolt, nut] = await Promise.all([
      prisma.inventory.create({ data: { sku: 'BF-BOLT', name: 'Bolt', stockQuantity: 10 } }),
      prisma.inventory.create({ data: { sku: 'BF-NUT', name: 'Nut', stockQuantity: 10 } }),
    ]);
    const items = [
      { inventoryId: nut.id, quantity: 1 },
      { inventoryId: bolt.id, quantity: 3 },
    ];
    const legacy = await prisma.order.create({
      data: {
        userId: USER_A,
        idempotencyKey: 'legacy-0001',
        requestHash: '',
        items: { create: items },
      },
    });
    const modern = await prisma.order.create({
      data: {
        userId: USER_A,
        idempotencyKey: 'modern-0001',
        requestHash: 'already-set',
        items: { create: [{ inventoryId: bolt.id, quantity: 1 }] },
      },
    });

    const updated = await backfillRequestHashes(client, logger, 1);
    const again = await backfillRequestHashes(client, logger, 1);

    expect(updated).toBe(1);
    expect(again).toBe(0);
    const rows = await prisma.order.findMany({ where: { id: { in: [legacy.id, modern.id] } } });
    expect(Object.fromEntries(rows.map((row) => [row.id, row.requestHash]))).toEqual({
      [legacy.id]: requestFingerprint(items),
      [modern.id]: 'already-set',
    });
  });
});
