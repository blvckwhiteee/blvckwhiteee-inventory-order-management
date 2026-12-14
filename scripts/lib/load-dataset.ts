import type { Client } from 'pg';

export interface LoadDatasetSize {
  customers: number;
  staff: number;
  items: number;
  orders: number;
}

export interface LoadDatasetCounts {
  customers: number;
  staff: number;
  items: number;
  orders: number;
  orderItems: number;
}

export interface LoadFixtures {
  customers: string[];
  staff: string[];
  inventory: string[];
  hotInventoryId: string;
  orders: { id: string; userId: string }[];
}

export const DEFAULT_LOAD_SIZE: LoadDatasetSize = {
  customers: 1000,
  staff: 10,
  items: 10000,
  orders: 100000,
};

const LOAD_EMAIL = '%@load.test';
const LOAD_SKU = 'LOAD-%';
const MAX_ITEMS_PER_ORDER = 3;
const MAX_QUANTITY = 5;
const INITIAL_STOCK = 1_000_000;
const HISTORY_DAYS = 90;
const SEED = 0.42;

const removeLoadRows = async (client: Client): Promise<void> => {
  await client.query(
    'DELETE FROM "Order" WHERE "userId" IN (SELECT id FROM "User" WHERE email LIKE $1)',
    [LOAD_EMAIL],
  );
  await client.query('DELETE FROM "Inventory" WHERE sku LIKE $1', [LOAD_SKU]);
  await client.query('DELETE FROM "User" WHERE email LIKE $1', [LOAD_EMAIL]);
};

const insertUsers = (client: Client, size: LoadDatasetSize) =>
  client.query(
    `INSERT INTO "User" (id, email, role)
     SELECT md5(format('load-customer-%s', g))::uuid::text,
            format('customer-%s@load.test', lpad(g::text, 5, '0')),
            'CUSTOMER'::"UserRole"
       FROM generate_series(1, $1::int) g
     UNION ALL
     SELECT md5(format('load-staff-%s', g))::uuid::text,
            format('staff-%s@load.test', lpad(g::text, 5, '0')),
            'STAFF'::"UserRole"
       FROM generate_series(1, $2::int) g`,
    [size.customers, size.staff],
  );

const insertInventory = (client: Client, size: LoadDatasetSize) =>
  client.query(
    `INSERT INTO "Inventory" (id, sku, name, "stockQuantity")
     SELECT md5(format('load-item-%s', g))::uuid::text,
            format('LOAD-%s', lpad(g::text, 6, '0')),
            format('Load item %s', g),
            $2::int
       FROM generate_series(1, $1::int) g`,
    [size.items, INITIAL_STOCK],
  );

const insertOrders = async (client: Client, size: LoadDatasetSize): Promise<void> => {
  await client.query(
    `CREATE TEMP TABLE load_orders ON COMMIT DROP AS
     SELECT g AS n,
            md5(format('load-order-%s', g))::uuid::text AS id,
            md5(format('load-customer-%s', 1 + floor(random() * $1::int)::int))::uuid::text AS user_id,
            least($2::int, 1 + floor(random() * $3::int)::int) AS item_count,
            floor(random() * $2::int)::int AS first_item,
            now() - random() * make_interval(days => $4::int) AS created_at
       FROM generate_series(1, $5::int) g`,
    [size.customers, size.items, MAX_ITEMS_PER_ORDER, HISTORY_DAYS, size.orders],
  );
  await client.query(
    `CREATE TEMP TABLE load_order_items ON COMMIT DROP AS
     SELECT md5(format('load-order-item-%s-%s', o.n, k))::uuid::text AS id,
            o.id AS order_id,
            md5(format('load-item-%s', 1 + (o.first_item + k) % $1::int))::uuid::text AS inventory_id,
            1 + floor(random() * $2::int)::int AS quantity
       FROM load_orders o
       CROSS JOIN LATERAL generate_series(0, o.item_count - 1) k`,
    [size.items, MAX_QUANTITY],
  );
  await client.query(
    `INSERT INTO "Order" (id, "userId", "idempotencyKey", "requestHash", status, "createdAt")
     SELECT o.id, o.user_id, format('load-%s', o.n), h.hash, 'CREATED'::"OrderStatus", o.created_at
       FROM load_orders o
       JOIN (SELECT order_id,
                    encode(sha256(convert_to(
                      '[' || string_agg(format('["%s",%s]', inventory_id, quantity), ','
                                        ORDER BY inventory_id COLLATE "C") || ']',
                      'UTF8')), 'hex') AS hash
               FROM load_order_items
              GROUP BY order_id) h ON h.order_id = o.id`,
  );
  await client.query(
    `INSERT INTO "OrderItem" (id, "orderId", "inventoryId", quantity)
     SELECT id, order_id, inventory_id, quantity FROM load_order_items`,
  );
};

export const countLoadDataset = async (client: Client): Promise<LoadDatasetCounts> => {
  const { rows } = await client.query<Record<keyof LoadDatasetCounts, string>>(
    `SELECT (SELECT count(*) FROM "User" WHERE email LIKE $1 AND role = 'CUSTOMER') AS customers,
            (SELECT count(*) FROM "User" WHERE email LIKE $1 AND role = 'STAFF') AS staff,
            (SELECT count(*) FROM "Inventory" WHERE sku LIKE $2) AS items,
            (SELECT count(*) FROM "Order" o JOIN "User" u ON u.id = o."userId"
              WHERE u.email LIKE $1) AS orders,
            (SELECT count(*) FROM "OrderItem" oi JOIN "Inventory" i ON i.id = oi."inventoryId"
              WHERE i.sku LIKE $2) AS "orderItems"`,
    [LOAD_EMAIL, LOAD_SKU],
  );
  const row = rows[0];
  return {
    customers: Number(row.customers),
    staff: Number(row.staff),
    items: Number(row.items),
    orders: Number(row.orders),
    orderItems: Number(row.orderItems),
  };
};

export const seedLoadDataset = async (
  client: Client,
  size: LoadDatasetSize = DEFAULT_LOAD_SIZE,
): Promise<LoadDatasetCounts> => {
  await client.query('BEGIN');
  try {
    await client.query('SELECT setseed($1)', [SEED]);
    await removeLoadRows(client);
    await insertUsers(client, size);
    await insertInventory(client, size);
    await insertOrders(client, size);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
  await client.query('ANALYZE "User", "Inventory", "Order", "OrderItem"');
  return countLoadDataset(client);
};

export const readLoadFixtures = async (
  client: Client,
  orderSample = 2000,
): Promise<LoadFixtures> => {
  const ids = async (sql: string, params: unknown[]) =>
    (await client.query<{ id: string }>(sql, params)).rows.map((row) => row.id);

  const customers = await ids(
    `SELECT id FROM "User" WHERE email LIKE $1 AND role = 'CUSTOMER' ORDER BY email`,
    [LOAD_EMAIL],
  );
  const staff = await ids(
    `SELECT id FROM "User" WHERE email LIKE $1 AND role = 'STAFF' ORDER BY email`,
    [LOAD_EMAIL],
  );
  const inventory = await ids(`SELECT id FROM "Inventory" WHERE sku LIKE $1 ORDER BY sku`, [
    LOAD_SKU,
  ]);
  const orders = (
    await client.query<{ id: string; userId: string }>(
      `SELECT o.id, o."userId" FROM "Order" o JOIN "User" u ON u.id = o."userId"
        WHERE u.email LIKE $1 ORDER BY o.id LIMIT $2`,
      [LOAD_EMAIL, orderSample],
    )
  ).rows;

  return { customers, staff, inventory, hotInventoryId: inventory[0] ?? '', orders };
};
