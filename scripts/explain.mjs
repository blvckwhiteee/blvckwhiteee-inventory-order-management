import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import pg from 'pg';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const REPEATS = Number(process.env.EXPLAIN_REPEATS ?? 5);
const FIXTURES = resolve('reports', 'load', 'fixtures.json');

const CATALOG_PAGE_ROWS = 51;
const ORDER_COLUMNS = `id, "userId", "idempotencyKey", "requestHash", status::text, "createdAt"`;
const INVENTORY_COLUMNS = `id, sku, name, "stockQuantity"`;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const flatten = (node, depth = 0) => [
  { node, depth },
  ...(node.Plans ?? []).flatMap((child) => flatten(child, depth + 1)),
];

const describeNode = ({ node }) =>
  [
    node['Node Type'],
    node['Index Name'] ? `using ${node['Index Name']}` : '',
    node['Relation Name'] && !node['Index Name'] ? `on ${node['Relation Name']}` : '',
  ]
    .filter(Boolean)
    .join(' ');

const explainOnce = async (client, sql, params, rollback) => {
  if (rollback) {
    await client.query('BEGIN');
  }
  try {
    const { rows } = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params);
    return rows[0]['QUERY PLAN'][0];
  } finally {
    if (rollback) {
      await client.query('ROLLBACK');
    }
  }
};

const explainText = async (client, sql, params, rollback) => {
  if (rollback) {
    await client.query('BEGIN');
  }
  try {
    const { rows } = await client.query(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, params);
    return rows.map((row) => row['QUERY PLAN']).join('\n');
  } finally {
    if (rollback) {
      await client.query('ROLLBACK');
    }
  }
};

const analyze = async (client, { name, route, sql, params, rollback = false }) => {
  const runs = [];
  for (let i = 0; i < REPEATS; i += 1) {
    runs.push(await explainOnce(client, sql, params, rollback));
  }
  const last = runs[runs.length - 1];
  const nodes = flatten(last.Plan);
  return {
    name,
    route,
    sql,
    planningMs: median(runs.map((run) => run['Planning Time'])),
    executionMs: median(runs.map((run) => run['Execution Time'])),
    rows: last.Plan['Actual Rows'] * (last.Plan['Actual Loops'] ?? 1),
    sharedHit: last.Plan['Shared Hit Blocks'] ?? 0,
    sharedRead: last.Plan['Shared Read Blocks'] ?? 0,
    nodes: nodes.map(describeNode),
    seqScans: nodes
      .filter(({ node }) => node['Node Type'] === 'Seq Scan')
      .map(({ node }) => node['Relation Name']),
    plan: await explainText(client, sql, params, rollback),
  };
};

const valuesPlaceholders = (count) =>
  Array.from({ length: count }, (_, i) => `($${i * 2 + 1}::text, $${i * 2 + 2}::int)`).join(', ');

const buildQueries = async (client, fixtures) => {
  const userId = fixtures.customers[0];
  const ownOrder = fixtures.orders[0];
  const orderIds = (
    await client.query(`SELECT id FROM "Order" WHERE "userId" = $1`, [userId])
  ).rows.map((row) => row.id);
  const inventoryIds = (
    await client.query(
      `SELECT DISTINCT "inventoryId" AS id FROM "OrderItem" WHERE "orderId" = ANY($1)`,
      [orderIds],
    )
  ).rows.map((row) => row.id);
  const orderItems = fixtures.inventory.slice(0, 3).map((id) => [id, 1]);
  const middleSku = (
    await client.query(`SELECT sku FROM "Inventory" ORDER BY sku OFFSET $1 LIMIT 1`, [
      Math.floor(fixtures.inventory.length / 2),
    ])
  ).rows[0].sku;

  return [
    {
      name: 'catalog: first page',
      route: 'GET /inventory',
      sql: `SELECT ${INVENTORY_COLUMNS} FROM "Inventory" ORDER BY sku ASC LIMIT $1`,
      params: [CATALOG_PAGE_ROWS],
    },
    {
      name: 'catalog: page after a cursor',
      route: 'GET /inventory?after=',
      sql: `SELECT ${INVENTORY_COLUMNS} FROM "Inventory" WHERE sku > $1 ORDER BY sku ASC LIMIT $2`,
      params: [middleSku, CATALOG_PAGE_ROWS],
    },
    {
      name: 'my orders',
      route: 'GET /orders (1/3)',
      sql: `SELECT ${ORDER_COLUMNS} FROM "Order" WHERE "userId" = $1 ORDER BY "createdAt" DESC, id DESC`,
      params: [userId],
    },
    {
      name: 'my orders: items',
      route: 'GET /orders (2/3)',
      sql: `SELECT id, "orderId", "inventoryId", quantity FROM "OrderItem" WHERE "orderId" = ANY($1)`,
      params: [orderIds],
    },
    {
      name: 'my orders: items inventory',
      route: 'GET /orders (3/3)',
      sql: `SELECT ${INVENTORY_COLUMNS} FROM "Inventory" WHERE id = ANY($1)`,
      params: [inventoryIds],
    },
    {
      name: 'order by id',
      route: 'GET /orders/:id',
      sql: `SELECT ${ORDER_COLUMNS} FROM "Order" WHERE id = $1 LIMIT 1`,
      params: [ownOrder.id],
    },
    {
      name: 'idempotency lookup',
      route: 'POST /orders (1/3)',
      sql: `SELECT ${ORDER_COLUMNS} FROM "Order" WHERE "userId" = $1 AND "idempotencyKey" = $2 LIMIT 1`,
      params: [userId, 'explain-missing-key'],
    },
    {
      name: 'stock decrement',
      route: 'POST /orders (2/3)',
      sql: `UPDATE "Inventory" AS i SET "stockQuantity" = i."stockQuantity" - v.quantity
              FROM (VALUES ${valuesPlaceholders(orderItems.length)}) AS v(id, quantity)
             WHERE i.id = v.id AND i."stockQuantity" >= v.quantity RETURNING i.id`,
      params: orderItems.flat(),
      rollback: true,
    },
    {
      name: 'order items by order',
      route: 'POST /orders (3/3), GET /orders/:id',
      sql: `SELECT id, "orderId", "inventoryId", quantity FROM "OrderItem" WHERE "orderId" = $1`,
      params: [ownOrder.id],
    },
  ];
};

const TABLES = `
  SELECT relname AS table, n_live_tup AS rows,
         pg_size_pretty(pg_table_size(relid)) AS "tableSize",
         pg_size_pretty(pg_indexes_size(relid)) AS "indexSize"
    FROM pg_stat_user_tables
   WHERE relname IN ('User', 'Inventory', 'Order', 'OrderItem')
   ORDER BY relname`;

const INDEXES = `
  SELECT t.relname AS table, c.relname AS index, pg_size_pretty(pg_relation_size(c.oid)) AS size,
         pg_get_indexdef(c.oid) AS definition
    FROM pg_index x
    JOIN pg_class c ON c.oid = x.indexrelid
    JOIN pg_class t ON t.oid = x.indrelid
   WHERE t.relname IN ('User', 'Inventory', 'Order', 'OrderItem')
   ORDER BY t.relname, c.relname`;

const toMarkdown = ({ meta, tables, indexes, results }) =>
  [
    `# EXPLAIN ANALYZE ${meta.startedAt}`,
    '',
    `- commit: \`${meta.sha}\`${meta.dirty ? ' (working tree dirty)' : ''}; database \`${meta.database}\``,
    `- each query: EXPLAIN (ANALYZE, BUFFERS) ${REPEATS} times, median planning/execution time (warm cache); writes run inside BEGIN/ROLLBACK`,
    '',
    '## Tables',
    '',
    '| Table | Rows | Table size | Index size |',
    '| --- | --- | --- | --- |',
    ...tables.map((t) => `| ${t.table} | ${t.rows} | ${t.tableSize} | ${t.indexSize} |`),
    '',
    '## Indexes',
    '',
    '| Table | Index | Size | Definition |',
    '| --- | --- | --- | --- |',
    ...indexes.map((i) => `| ${i.table} | ${i.index} | ${i.size} | \`${i.definition}\` |`),
    '',
    '## Hot queries',
    '',
    '| Query | Route | Rows | Planning ms | Execution ms | Buffers hit/read | Seq Scan | Plan nodes |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.name} | ${r.route} | ${r.rows} | ${r.planningMs.toFixed(3)} | ${r.executionMs.toFixed(3)} | ${r.sharedHit}/${r.sharedRead} | ${r.seqScans.join(', ') || '-'} | ${r.nodes.join(' > ')} |`,
    ),
    '',
    '## Plans',
    '',
    ...results.flatMap((r) => [
      `### ${r.name} (${r.route})`,
      '',
      '```sql',
      r.sql.replace(/\s+/g, ' ').trim(),
      '```',
      '',
      '```text',
      r.plan,
      '```',
      '',
    ]),
  ].join('\n');

const main = async () => {
  const url = new URL(process.env.LOAD_DATABASE_URL ?? '');
  if (!url.pathname.endsWith('_load')) {
    throw new Error('LOAD_DATABASE_URL must point to the *_load database (see .env.example)');
  }
  if (!existsSync(FIXTURES)) {
    throw new Error('reports/load/fixtures.json is missing: run npm run db:seed:load first');
  }
  const fixtures = JSON.parse(readFileSync(FIXTURES, 'utf8'));
  const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const sha = git(['rev-parse', 'HEAD']);
  const dirty = git(['status', '--porcelain', '--untracked-files=no']) !== '';
  const startedAt = new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = resolve('reports', 'explain', 'runs', `${startedAt}-${sha.slice(0, 7)}`);
  mkdirSync(runDir, { recursive: true });

  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query('ANALYZE');
    const tables = (await client.query(TABLES)).rows;
    const indexes = (await client.query(INDEXES)).rows;
    const results = [];
    for (const query of await buildQueries(client, fixtures)) {
      results.push(await analyze(client, query));
    }
    const report = {
      meta: { startedAt, sha, dirty, database: url.pathname.slice(1) },
      tables,
      indexes,
      results,
    };
    writeFileSync(join(runDir, 'report.json'), JSON.stringify(report, null, 2));
    const markdown = toMarkdown(report);
    writeFileSync(join(runDir, 'report.md'), markdown);
    process.stdout.write(`${markdown}\nreport: ${runDir}\n`);
  } finally {
    await client.end();
  }
};

main().catch((err) => {
  process.stderr.write(`[explain] ${err.message}\n`);
  process.exit(1);
});
