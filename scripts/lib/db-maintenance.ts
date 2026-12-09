import type { Client } from 'pg';
import { requestFingerprint } from '../../src/modules/orders/orders.service';
import type { AppLogger } from '../../src/utils/logger';

/**
 * Non-blocking database maintenance that must NOT run on container start
 * (adr/06-zero-downtime-migrations.md): heavy indexes and data backfills.
 * Both functions are idempotent and safe to re-run.
 */

interface ConcurrentIndex {
  name: string;
  table: string;
  columns: string;
}

/** Indexes built CONCURRENTLY before the release whose migration declares them. */
export const CONCURRENT_INDEXES: readonly ConcurrentIndex[] = [
  { name: 'OrderItem_inventoryId_idx', table: 'OrderItem', columns: '"inventoryId"' },
];

export type IndexOutcome = 'created' | 'already-valid' | 'rebuilt';

/**
 * CREATE INDEX CONCURRENTLY does not block writes, but cannot run in a
 * transaction and leaves an INVALID index behind if it fails midway; such an
 * index is dropped (also CONCURRENTLY) and built again.
 */
export const ensureConcurrentIndexes = async (
  client: Client,
  logger: AppLogger,
  indexes: readonly ConcurrentIndex[] = CONCURRENT_INDEXES,
): Promise<Record<string, IndexOutcome>> => {
  const outcomes: Record<string, IndexOutcome> = {};
  for (const index of indexes) {
    const existing = await client.query<{ valid: boolean }>(
      `SELECT i.indisvalid AS valid
         FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
        WHERE c.relname = $1`,
      [index.name],
    );
    const found = existing.rows[0];
    if (found?.valid) {
      outcomes[index.name] = 'already-valid';
      logger.info({ index: index.name }, 'index already valid, skipped');
      continue;
    }
    if (found) {
      logger.warn({ index: index.name }, 'invalid index found, dropping it concurrently');
      await client.query(`DROP INDEX CONCURRENTLY IF EXISTS "${index.name}"`);
    }
    const startedAt = performance.now();
    await client.query(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${index.name}" ON "${index.table}" (${index.columns})`,
    );
    outcomes[index.name] = found ? 'rebuilt' : 'created';
    logger.info(
      { index: index.name, durationMs: Math.round(performance.now() - startedAt) },
      'index built concurrently',
    );
  }
  return outcomes;
};

/**
 * Backfills Order.requestHash for orders created before the requestHash
 * migration ('' = no fingerprint), computing it from their OrderItem rows in
 * batches: one read and one UPDATE ... FROM unnest(ids, hashes) per batch, so no
 * long-running transaction and no per-order query. Rows changed concurrently
 * are skipped by the `requestHash = ''` guard.
 */
export const backfillRequestHashes = async (
  client: Client,
  logger: AppLogger,
  batchSize = 500,
): Promise<number> => {
  let updated = 0;
  for (;;) {
    const batch = await client.query<{ orderId: string; inventoryId: string; quantity: number }>(
      `SELECT o.id AS "orderId", oi."inventoryId", oi.quantity
         FROM (SELECT id FROM "Order" WHERE "requestHash" = '' ORDER BY id LIMIT $1) o
         JOIN "OrderItem" oi ON oi."orderId" = o.id`,
      [batchSize],
    );
    if (batch.rows.length === 0) {
      break;
    }
    const itemsByOrder = new Map<string, { inventoryId: string; quantity: number }[]>();
    for (const row of batch.rows) {
      const items = itemsByOrder.get(row.orderId) ?? [];
      items.push({ inventoryId: row.inventoryId, quantity: row.quantity });
      itemsByOrder.set(row.orderId, items);
    }
    const ids = [...itemsByOrder.keys()];
    const hashes = ids.map((id) => requestFingerprint(itemsByOrder.get(id) ?? []));
    const result = await client.query(
      `UPDATE "Order" AS o SET "requestHash" = v.hash
         FROM unnest($1::text[], $2::text[]) AS v(id, hash)
        WHERE o.id = v.id AND o."requestHash" = ''`,
      [ids, hashes],
    );
    updated += result.rowCount ?? 0;
    logger.info({ batch: ids.length, updatedTotal: updated }, 'requestHash backfill batch');
  }
  logger.info({ updated }, 'requestHash backfill finished');
  return updated;
};
