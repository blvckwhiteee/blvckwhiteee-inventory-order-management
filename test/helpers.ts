import { buildApp, type App } from '../src/app';
import { createContainer, type ContainerOptions } from '../src/container';
import { InMemoryStore } from '../src/db/memory-store';
import { createLogger } from '../src/utils/logger';

export const USER_A = '11111111-1111-4111-8111-111111111111';
export const USER_B = '22222222-2222-4222-8222-222222222222';

/** Empty store that knows USER_A and USER_B (like rows in the User table). */
export const createTestStore = (): InMemoryStore => {
  const store = new InMemoryStore();
  store.users.add(USER_A);
  store.users.add(USER_B);
  return store;
};

export const createTestApp = (options: ContainerOptions = {}): App =>
  buildApp(
    createContainer({
      logger: createLogger({ level: 'silent' }),
      store: createTestStore(),
      ...options,
    }),
  );

export const createItem = async (
  app: App,
  body: { sku: string; name?: string; stockQuantity: number },
): Promise<{ id: string; sku: string; name: string; stockQuantity: number }> => {
  const response = await app.inject({
    method: 'POST',
    url: '/inventory',
    payload: { name: `Item ${body.sku}`, ...body },
  });
  if (response.statusCode !== 201) {
    throw new Error(`Failed to create inventory item: ${response.body}`);
  }
  return response.json();
};

export const placeOrder = (
  app: App,
  options: {
    userId?: string;
    idempotencyKey?: string;
    items: { inventoryId: string; quantity: number }[];
  },
) =>
  app.inject({
    method: 'POST',
    url: '/orders',
    headers: {
      'x-user-id': options.userId ?? USER_A,
      'idempotency-key': options.idempotencyKey ?? `key-${Math.random().toString(36).slice(2)}`,
    },
    payload: { items: options.items },
  });
