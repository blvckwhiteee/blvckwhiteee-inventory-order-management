import { randomUUID } from 'node:crypto';
import { describe, expect, inject, it } from 'vitest';
import { DEMO_STAFF, DEMO_USER } from '../src/db/demo-data';

/**
 * End-to-end: real `fetch` requests to the real API process started by
 * global-setup.ts (node dist/src/index.js on PostgreSQL), no app.inject().
 */
const baseUrl = inject('baseUrl');

interface ApiResponse {
  status: number;
  traceId: string | null;
  body: Record<string, unknown> & { id?: string; error?: string };
}

const api = async (
  method: string,
  path: string,
  {
    userId,
    body,
    headers = {},
  }: { userId?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResponse> => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(userId ? { 'x-user-id': userId } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    traceId: response.headers.get('x-trace-id'),
    body: text ? JSON.parse(text) : {},
  };
};

const stockOf = async (inventoryId: string): Promise<number> => {
  const catalog = await api('GET', '/inventory');
  const items = catalog.body as unknown as { id: string; stockQuantity: number }[];
  const item = items.find((candidate) => candidate.id === inventoryId);
  if (!item) {
    throw new Error(`inventory item ${inventoryId} not found`);
  }
  return item.stockQuantity;
};

const createItem = async (stockQuantity: number) => {
  const sku = `E2E-${randomUUID().slice(0, 8)}`;
  const created = await api('POST', '/inventory', {
    userId: DEMO_STAFF.id,
    body: { sku, name: `E2E item ${sku}`, stockQuantity },
  });
  expect(created.status).toBe(201);
  return created.body as { id: string; sku: string; stockQuantity: number };
};

describe('Order workflow over live HTTP', () => {
  it('creates an item, places an idempotent order and reads it back with the stock decreased once', async () => {
    const item = await createItem(10);
    const idempotencyKey = `e2e-${randomUUID()}`;
    const order = { items: [{ inventoryId: item.id, quantity: 3 }] };

    const created = await api('POST', '/orders', {
      userId: DEMO_USER.id,
      headers: { 'idempotency-key': idempotencyKey },
      body: order,
    });
    const replayed = await api('POST', '/orders', {
      userId: DEMO_USER.id,
      headers: { 'idempotency-key': idempotencyKey },
      body: order,
    });
    const read = await api('GET', `/orders/${created.body.id}`, { userId: DEMO_USER.id });

    expect(created.status).toBe(201);
    expect(created.traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(replayed.status).toBe(200);
    expect(replayed.body.id).toBe(created.body.id);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      id: created.body.id,
      userId: DEMO_USER.id,
      status: 'CREATED',
      items: [{ inventoryId: item.id, sku: item.sku, quantity: 3 }],
    });
    expect(await stockOf(item.id)).toBe(7);
  });

  it('cancels the order over HTTP and returns the stock', async () => {
    const item = await createItem(5);
    const created = await api('POST', '/orders', {
      userId: DEMO_USER.id,
      headers: { 'idempotency-key': `e2e-${randomUUID()}` },
      body: { items: [{ inventoryId: item.id, quantity: 5 }] },
    });

    const cancelled = await api('POST', `/orders/${created.body.id}/cancel`, {
      userId: DEMO_USER.id,
    });

    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(await stockOf(item.id)).toBe(5);
  });

  describe('errors', () => {
    it('400: missing Idempotency-Key and invalid quantity', async () => {
      const item = await createItem(1);

      const noKey = await api('POST', '/orders', {
        userId: DEMO_USER.id,
        body: { items: [{ inventoryId: item.id, quantity: 1 }] },
      });
      const zero = await api('POST', '/orders', {
        userId: DEMO_USER.id,
        headers: { 'idempotency-key': `e2e-${randomUUID()}` },
        body: { items: [{ inventoryId: item.id, quantity: 0 }] },
      });

      expect([noKey.status, noKey.body.error]).toEqual([400, 'VALIDATION_ERROR']);
      expect([zero.status, zero.body.error]).toEqual([400, 'VALIDATION_ERROR']);
      expect(await stockOf(item.id)).toBe(1);
    });

    it('404: unknown order and unknown inventory item', async () => {
      const order = await api('GET', `/orders/${randomUUID()}`, { userId: DEMO_USER.id });
      const inventory = await api('POST', '/orders', {
        userId: DEMO_USER.id,
        headers: { 'idempotency-key': `e2e-${randomUUID()}` },
        body: { items: [{ inventoryId: randomUUID(), quantity: 1 }] },
      });

      expect([order.status, order.body.error]).toEqual([404, 'ORDER_NOT_FOUND']);
      expect([inventory.status, inventory.body.error]).toEqual([404, 'INVENTORY_NOT_FOUND']);
    });

    it('409: insufficient stock leaves the stock unchanged', async () => {
      const item = await createItem(2);

      const response = await api('POST', '/orders', {
        userId: DEMO_USER.id,
        headers: { 'idempotency-key': `e2e-${randomUUID()}` },
        body: { items: [{ inventoryId: item.id, quantity: 3 }] },
      });

      expect([response.status, response.body.error]).toEqual([409, 'INSUFFICIENT_STOCK']);
      expect(await stockOf(item.id)).toBe(2);
    });
  });
});
