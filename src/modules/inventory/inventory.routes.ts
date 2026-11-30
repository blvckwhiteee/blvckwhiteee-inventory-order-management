import type { FastifyPluginAsync } from 'fastify';
import type { InventoryService } from './inventory.service';
import type { CreateInventoryItemInput } from './inventory.types';

const inventoryItemSchema = {
  type: 'object',
  required: ['id', 'sku', 'name', 'stockQuantity'],
  properties: {
    id: { type: 'string' },
    sku: { type: 'string' },
    name: { type: 'string' },
    stockQuantity: { type: 'integer' },
  },
} as const;

const createInventoryBodySchema = {
  type: 'object',
  required: ['sku', 'name', 'stockQuantity'],
  additionalProperties: false,
  properties: {
    sku: { type: 'string', minLength: 1, maxLength: 64 },
    name: { type: 'string', minLength: 1, maxLength: 200 },
    stockQuantity: { type: 'integer', minimum: 0 },
  },
} as const;

export const inventoryRoutes =
  (inventoryService: InventoryService): FastifyPluginAsync =>
  async (app) => {
    app.get(
      '/inventory',
      { schema: { response: { 200: { type: 'array', items: inventoryItemSchema } } } },
      () => inventoryService.list(),
    );

    app.post<{ Body: CreateInventoryItemInput }>(
      '/inventory',
      { schema: { body: createInventoryBodySchema, response: { 201: inventoryItemSchema } } },
      async (request, reply) => {
        const item = await inventoryService.create(request.body);
        return reply.code(201).send(item);
      },
    );
  };
