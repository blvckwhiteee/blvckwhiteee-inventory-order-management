import { describe, expect, it } from 'vitest';
import { DEMO_INVENTORY, DEMO_USER } from '../src/db/demo-data';
import { InMemoryStore } from '../src/db/memory-store';
import { createTestApp, placeOrder } from './helpers';

describe('In-memory mode with static demo data (npm run start:memory)', () => {
  it('serves the demo inventory and accepts an order for the demo user', async () => {
    const app = createTestApp({ store: InMemoryStore.withDemoData() });

    const inventory = await app.inject({ method: 'GET', url: '/inventory' });
    const order = await placeOrder(app, {
      userId: DEMO_USER.id,
      items: [{ inventoryId: DEMO_INVENTORY[0].id, quantity: 1 }],
    });
    await app.close();

    expect(inventory.json().items).toHaveLength(DEMO_INVENTORY.length);
    expect(order.statusCode).toBe(201);
  });
});
