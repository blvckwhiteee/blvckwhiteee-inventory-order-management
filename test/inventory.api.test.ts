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

  it('GET /inventory returns an empty page initially', async () => {
    const response = await app.inject({ method: 'GET', url: '/inventory' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [], nextCursor: null });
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
    expect(response.json().items.map((item: { sku: string }) => item.sku)).toEqual([
      'SKU-A',
      'SKU-B',
    ]);
    expect(response.json().nextCursor).toBeNull();
  });

  describe('GET /inventory pages', () => {
    const seedCatalog = async (count: number) => {
      for (let n = 1; n <= count; n += 1) {
        await createItem(app, { sku: `P-${String(n).padStart(4, '0')}`, stockQuantity: n });
      }
    };
    const page = async (query: string) => {
      const response = await app.inject({ method: 'GET', url: `/inventory${query}` });
      return { statusCode: response.statusCode, body: response.json() };
    };

    it('returns at most 50 items by default and a cursor to the next page', async () => {
      await seedCatalog(120);

      const { statusCode, body } = await page('');

      expect(statusCode).toBe(200);
      expect(body.items).toHaveLength(50);
      expect(body.items[0].sku).toBe('P-0001');
      expect(body.nextCursor).toBe('P-0050');
    });

    it('never returns more than 100 items, however large the catalog is', async () => {
      await seedCatalog(150);

      const { body } = await page('?limit=100');

      expect(body.items).toHaveLength(100);
      expect(body.nextCursor).toBe('P-0100');
    });

    it('walks every item exactly once by following nextCursor', async () => {
      await seedCatalog(130);
      const skus: string[] = [];
      let query = '?limit=40';

      for (let requests = 0; requests < 10; requests += 1) {
        const { body } = await page(query);
        skus.push(...body.items.map((item: { sku: string }) => item.sku));
        if (body.nextCursor === null) {
          break;
        }
        query = `?limit=40&after=${encodeURIComponent(body.nextCursor)}`;
      }

      expect(skus).toHaveLength(130);
      expect(new Set(skus).size).toBe(130);
      expect(skus).toEqual([...skus].sort());
    });

    it.each(['?limit=0', '?limit=101', '?limit=abc', '?limit=1.5', '?after=', '?page=2'])(
      'rejects %s with 400 VALIDATION_ERROR',
      async (query) => {
        const { statusCode, body } = await page(query);

        expect(statusCode).toBe(400);
        expect(body).toMatchObject({ error: 'VALIDATION_ERROR' });
      },
    );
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
      expect(list.json().items).toEqual([]);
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
