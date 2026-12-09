/* global process, console, fetch */
/**
 * Runs the README scenario against a RUNNING server (`make verify`):
 *   make db     -> PostgreSQL in Docker, migrations, demo seed
 *   make start  -> build and start the API
 *   make verify -> this script (BASE_URL, default http://localhost:3000)
 * Prints one line per check and the version reported by GET /version.
 * Idempotency keys are unique per run, so it can be repeated on the same DB.
 */
import { randomUUID } from 'node:crypto';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const CUSTOMER = '00000000-0000-4000-8000-000000000001';
const STAFF = '00000000-0000-4000-8000-000000000002';
const BOLT = '10000000-0000-4000-8000-000000000001';
const WASHER = '10000000-0000-4000-8000-000000000003';

const call = async (method, path, { userId, body, headers = {}, rawBody } = {}) => {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body !== undefined || rawBody !== undefined
        ? { 'content-type': 'application/json' }
        : {}),
      ...(userId ? { 'x-user-id': userId } : {}),
      ...headers,
    },
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  return {
    status: response.status,
    traceId: response.headers.get('x-trace-id'),
    json: text ? JSON.parse(text) : null,
  };
};

const stockOf = async (id) =>
  (await call('GET', '/inventory?limit=100')).json.items.find((item) => item.id === id)
    .stockQuantity;

const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

const main = async () => {
  const version = await call('GET', '/version');
  check('GET /version -> 200', version.status === 200, `version ${version.json?.version}`);

  const catalog = await call('GET', '/inventory');
  check(
    'GET /inventory -> 200',
    catalog.status === 200,
    `${catalog.json.items.length} items, nextCursor ${catalog.json.nextCursor}`,
  );

  const restock = await call('POST', `/inventory/${BOLT}/restock`, {
    userId: STAFF,
    body: { quantity: 5 },
  });
  check('restock by STAFF -> 200', restock.status === 200, `stock ${restock.json?.stockQuantity}`);
  const forbidden = await call('POST', `/inventory/${BOLT}/restock`, {
    userId: CUSTOMER,
    body: { quantity: 5 },
  });
  check('restock by CUSTOMER -> 403', forbidden.status === 403, forbidden.json?.error);
  const anonymous = await call('POST', `/inventory/${BOLT}/restock`, { body: { quantity: 5 } });
  check('restock without x-user-id -> 400', anonymous.status === 400, anonymous.json?.error);

  const stockBefore = await stockOf(BOLT);
  const key = `verify-${randomUUID()}`;
  const orderBody = { items: [{ inventoryId: BOLT, quantity: 2 }] };
  const order = await call('POST', '/orders', {
    userId: CUSTOMER,
    headers: { 'idempotency-key': key },
    body: orderBody,
  });
  check('POST /orders -> 201', order.status === 201, `order ${order.json?.id}`);
  const replay = await call('POST', '/orders', {
    userId: CUSTOMER,
    headers: { 'idempotency-key': key },
    body: orderBody,
  });
  check(
    'repeat with the same Idempotency-Key -> 200, same order, no second decrement',
    replay.status === 200 &&
      replay.json?.id === order.json?.id &&
      (await stockOf(BOLT)) === stockBefore - 2,
  );
  const short = await call('POST', '/orders', {
    userId: CUSTOMER,
    headers: { 'idempotency-key': `verify-${randomUUID()}` },
    body: { items: [{ inventoryId: WASHER, quantity: 1000 }] },
  });
  check('insufficient stock -> 409', short.status === 409, short.json?.error);
  const broken = await call('POST', '/orders', {
    userId: CUSTOMER,
    headers: { 'idempotency-key': `verify-${randomUUID()}` },
    rawBody: '{"items": [',
  });
  check('malformed JSON -> 400', broken.status === 400, broken.json?.error);

  const cancel = await call('POST', `/orders/${order.json?.id}/cancel`, { userId: CUSTOMER });
  check(
    'cancel -> 200 CANCELLED, stock returned',
    cancel.status === 200 &&
      cancel.json?.status === 'CANCELLED' &&
      (await stockOf(BOLT)) === stockBefore,
  );
  const cancelAgain = await call('POST', `/orders/${order.json?.id}/cancel`, { userId: CUSTOMER });
  check('cancel again -> 409', cancelAgain.status === 409, cancelAgain.json?.error);

  const first = await call('GET', '/health', { headers: { 'x-trace-id': 'same-client-id' } });
  const second = await call('GET', '/health', { headers: { 'x-trace-id': 'same-client-id' } });
  check(
    'same incoming x-trace-id -> different server traceIds',
    first.traceId !== second.traceId && first.json?.correlationId === 'same-client-id',
  );

  const passed = results.filter(Boolean).length;
  console.log(
    `\n${passed}/${results.length} checks passed; version /version: ${version.json?.version}`,
  );
  process.exit(passed === results.length ? 0 : 1);
};

main().catch((error) => {
  console.error(`verify failed: ${error.message} (is the API running at ${BASE_URL}?)`);
  process.exit(1);
});
