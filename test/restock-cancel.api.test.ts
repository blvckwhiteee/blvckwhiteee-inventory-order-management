import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { STAFF_ID, USER_A, USER_B, createItem, createTestApp, placeOrder } from './helpers';

const stockOf = async (app: App, sku: string): Promise<number> => {
  const response = await app.inject({ method: 'GET', url: '/inventory?limit=100' });
  const items: { sku: string; stockQuantity: number }[] = response.json().items;
  return items.find((item) => item.sku === sku)?.stockQuantity ?? -1;
};

describe('Restock and order cancellation (in-memory)', () => {
  let app: App;

  beforeEach(() => {
    app = createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('POST /inventory/:id/restock', () => {
    const restock = (id: string, userId: string | undefined, quantity: number) =>
      app.inject({
        method: 'POST',
        url: `/inventory/${id}/restock`,
        headers: userId ? { 'x-user-id': userId } : {},
        payload: { quantity },
      });

    it('adds stock for STAFF and returns the updated item', async () => {
      const item = await createItem(app, { sku: 'RS-1', stockQuantity: 2 });

      const response = await restock(item.id, STAFF_ID, 5);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: item.id, stockQuantity: 7 });
    });

    it('returns 403 for a customer and 400 without x-user-id, keeping the stock', async () => {
      const item = await createItem(app, { sku: 'RS-2', stockQuantity: 2 });

      const customer = await restock(item.id, USER_A, 5);
      const anonymous = await restock(item.id, undefined, 5);

      expect(customer.statusCode).toBe(403);
      expect(customer.json()).toMatchObject({ error: 'FORBIDDEN' });
      expect(anonymous.statusCode).toBe(400);
      expect(await stockOf(app, 'RS-2')).toBe(2);
    });

    it('returns 404 for an unknown item and 400 for a non-positive quantity', async () => {
      const missing = await restock('44444444-4444-4444-8444-444444444444', STAFF_ID, 1);
      const item = await createItem(app, { sku: 'RS-3', stockQuantity: 1 });
      const zero = await restock(item.id, STAFF_ID, 0);

      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toMatchObject({
        error: 'INVENTORY_NOT_FOUND',
        message: 'Inventory item 44444444-4444-4444-8444-444444444444 not found',
      });
      expect(zero.statusCode).toBe(400);
    });
  });

  describe('POST /orders/:id/cancel', () => {
    const cancel = (id: string, userId: string) =>
      app.inject({ method: 'POST', url: `/orders/${id}/cancel`, headers: { 'x-user-id': userId } });

    it('cancels an own order and returns its stock', async () => {
      const first = await createItem(app, { sku: 'CN-A', stockQuantity: 5 });
      const second = await createItem(app, { sku: 'CN-B', stockQuantity: 5 });
      const order = await placeOrder(app, {
        items: [
          { inventoryId: first.id, quantity: 2 },
          { inventoryId: second.id, quantity: 3 },
        ],
      });

      const response = await cancel(order.json().id, USER_A);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: order.json().id, status: 'CANCELLED' });
      expect(await stockOf(app, 'CN-A')).toBe(5);
      expect(await stockOf(app, 'CN-B')).toBe(5);
    });

    it('rejects a second cancellation with 409 and does not return stock twice', async () => {
      const item = await createItem(app, { sku: 'CN-TWICE', stockQuantity: 5 });
      const order = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

      await cancel(order.json().id, USER_A);
      const again = await cancel(order.json().id, USER_A);

      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ error: 'ORDER_ALREADY_CANCELLED' });
      expect(await stockOf(app, 'CN-TWICE')).toBe(5);
    });

    it("returns 404 for another user's order and leaves it untouched", async () => {
      const item = await createItem(app, { sku: 'CN-FOREIGN', stockQuantity: 5 });
      const order = await placeOrder(app, { items: [{ inventoryId: item.id, quantity: 2 }] });

      const response = await cancel(order.json().id, USER_B);

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: 'ORDER_NOT_FOUND' });
      expect(await stockOf(app, 'CN-FOREIGN')).toBe(3);
    });
  });
});
