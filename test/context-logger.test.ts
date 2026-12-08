import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { createContainer } from '../src/container';
import { createLogger } from '../src/utils/logger';
import { AppError } from '../src/utils/AppError';
import { STAFF_ID, USER_A, createItem, createTestStore, placeOrder } from './helpers';

interface LogLine {
  level: number;
  msg: string;
  traceId?: string;
  userId?: string;
  correlationId?: string;
}

const setup = () => {
  const lines: LogLine[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (chunk: string) => lines.push(JSON.parse(chunk) as LogLine) },
  });
  const container = createContainer({ logger, store: createTestStore() });
  const app = buildApp(container);
  return { app, container, lines };
};

describe('Context-bound logger', () => {
  it('adds traceId and userId to every log line of a request across all layers', async () => {
    const { app, lines } = setup();
    const item = await createItem(app, { sku: 'LOG-1', stockQuantity: 1 });
    lines.length = 0;

    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { 'x-trace-id': 'trace-123', 'x-user-id': USER_A, 'idempotency-key': 'log-key-1' },
      payload: { items: [{ inventoryId: item.id, quantity: 5 }] },
    });
    await app.close();

    expect(response.statusCode).toBe(409);
    const traceId = response.headers['x-trace-id'];
    expect(traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.json()).toMatchObject({ error: 'INSUFFICIENT_STOCK', traceId });
    expect(lines.map((line) => line.msg)).toEqual([
      'incoming request',
      'orders.findByIdempotencyKey',
      'inventory.decrementStock',
      'inventory.findByIds',
      'business logic error',
      'request completed',
    ]);
    for (const line of lines) {
      expect(line).toMatchObject({ traceId, correlationId: 'trace-123', userId: USER_A });
    }
  });

  it('gives two requests with the same incoming x-trace-id different traceIds and one correlationId', async () => {
    const { app, lines } = setup();

    const first = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-trace-id': 'shared' },
    });
    const second = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-trace-id': 'shared' },
    });
    await app.close();

    const firstTrace = first.headers['x-trace-id'];
    const secondTrace = second.headers['x-trace-id'];
    expect(firstTrace).not.toBe(secondTrace);
    expect(lines.filter((line) => line.traceId === firstTrace)).toHaveLength(2);
    expect(lines.filter((line) => line.traceId === secondTrace)).toHaveLength(2);
    expect(lines.every((line) => line.correlationId === 'shared')).toBe(true);
  });

  it('always generates the traceId and drops an unsafe x-trace-id', async () => {
    const { app, lines } = setup();
    app.get('/fail', async () => {
      throw new AppError(404, 'Not found', 'NOT_FOUND');
    });

    const response = await app.inject({
      method: 'GET',
      url: '/fail',
      headers: { 'x-trace-id': 'bad value\nwith newline' },
    });
    await app.close();

    const traceId = response.headers['x-trace-id'];
    expect(traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.json()).toMatchObject({ error: 'NOT_FOUND', traceId });
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(line.traceId).toBe(traceId);
      expect(line.userId).toBeUndefined();
      expect(line.correlationId).toBeUndefined();
    }
  });

  it('attributes inventory changes to the initiator: "inventory item created" carries userId', async () => {
    const { app, lines } = setup();

    await createItem(app, { sku: 'LOG-STAFF', stockQuantity: 1 });
    await app.close();

    expect(lines.find((line) => line.msg === 'inventory item created')).toMatchObject({
      userId: STAFF_ID,
      traceId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('logs every inventory business operation with its key fields', async () => {
    const { app, lines } = setup();
    const item = await createItem(app, { sku: 'LOG-OPS', stockQuantity: 5 });
    await app.inject({
      method: 'POST',
      url: `/inventory/${item.id}/restock`,
      headers: { 'x-user-id': STAFF_ID },
      payload: { quantity: 4 },
    });
    const order = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });
    await app.inject({
      method: 'POST',
      url: `/orders/${order.json().id}/cancel`,
      headers: { 'x-user-id': USER_A },
    });
    await app.close();

    const find = (msg: string) => lines.find((line) => line.msg === msg);
    expect(find('inventory item created')).toMatchObject({
      inventoryId: item.id,
      userId: STAFF_ID,
    });
    expect(find('inventory item restocked')).toMatchObject({ inventoryId: item.id, quantity: 4 });
    expect(find('stock reserved')).toMatchObject({ itemCount: 1, userId: USER_A });
    expect(find('stock released')).toMatchObject({ itemCount: 1, userId: USER_A });
  });

  it('marks log lines written outside a request with traceId "system"', async () => {
    const { app, container, lines } = setup();
    container.logger.info('startup');
    await app.close();

    expect(lines.at(-1)).toMatchObject({ msg: 'startup', traceId: 'system' });
  });

  it('keeps the trace for orders placed through the helper', async () => {
    const { app, lines } = setup();
    const item = await createItem(app, { sku: 'LOG-2', stockQuantity: 2 });
    lines.length = 0;

    const response = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 1 }] });
    await app.close();

    expect(response.statusCode).toBe(201);
    const traceId = response.headers['x-trace-id'];
    expect(lines.every((line) => line.traceId === traceId)).toBe(true);
  });
});
