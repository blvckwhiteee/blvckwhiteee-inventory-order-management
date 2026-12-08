import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { STAFF_ID, USER_A, createItem, createTestApp } from './helpers';

describe('Inventory API (in-memory)', () => {
  let app: App;

  beforeEach(() => {
    app = createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('GET /inventory returns an empty list initially', async () => {
    const response = await app.inject({ method: 'GET', url: '/inventory' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([]);
  });

  it('POST /inventory creates an item and GET /inventory lists items sorted by sku', async () => {
    const created = await createItem(app, { sku: 'SKU-B', name: 'Bolt', stockQuantity: 10 });
    await createItem(app, { sku: 'SKU-A', name: 'Anchor', stockQuantity: 3 });

    expect(created).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      sku: 'SKU-B',
      name: 'Bolt',
      stockQuantity: 10,
    });

    const response = await app.inject({ method: 'GET', url: '/inventory' });
    expect(response.statusCode).toBe(200);
    expect(response.json().map((item: { sku: string }) => item.sku)).toEqual(['SKU-A', 'SKU-B']);
  });

  it('POST /inventory rejects a duplicate sku with 409', async () => {
    await createItem(app, { sku: 'DUP', stockQuantity: 1 });

    const response = await app.inject({
      method: 'POST',
      url: '/inventory',
      headers: { 'x-user-id': STAFF_ID },
      payload: { sku: 'DUP', name: 'Again', stockQuantity: 1 },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: 'SKU_ALREADY_EXISTS',
      message: 'SKU "DUP" already exists',
    });
  });

  describe('access: only STAFF changes the inventory', () => {
    const body = { sku: 'ACCESS', name: 'Access', stockQuantity: 1 };

    it('returns 400 without x-user-id', async () => {
      const response = await app.inject({ method: 'POST', url: '/inventory', payload: body });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    });

    it.each([
      ['a customer', USER_A],
      ['an unknown user', '99999999-9999-4999-8999-999999999999'],
    ])('returns 403 FORBIDDEN for %s', async (_name, userId) => {
      const response = await app.inject({
        method: 'POST',
        url: '/inventory',
        headers: { 'x-user-id': userId },
        payload: body,
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: 'FORBIDDEN' });
      const list = await app.inject({ method: 'GET', url: '/inventory' });
      expect(list.json()).toEqual([]);
    });
  });

  it.each([
    { sku: '', name: 'Empty sku', stockQuantity: 1 },
    { sku: 'NEG', name: 'Negative', stockQuantity: -1 },
    { sku: 'FRAC', name: 'Fraction', stockQuantity: 1.5 },
    { sku: 'EXTRA', name: 'Extra', stockQuantity: 1, price: 10 },
    { name: 'No sku', stockQuantity: 1 },
  ])('POST /inventory rejects invalid body %j with 400', async (payload) => {
    const response = await app.inject({
      method: 'POST',
      url: '/inventory',
      headers: { 'x-user-id': STAFF_ID },
      payload,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
  });
});
