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

/** Changes to the inventory are attributed to (and authorized for) this user. */
const initiatorHeadersSchema = {
  type: 'object',
  required: ['x-user-id'],
  properties: {
    'x-user-id': { type: 'string', format: 'uuid' },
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

const idParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
} as const;

const restockBodySchema = {
  type: 'object',
  required: ['quantity'],
  additionalProperties: false,
  properties: { quantity: { type: 'integer', minimum: 1 } },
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
      {
        schema: {
          headers: initiatorHeadersSchema,
          body: createInventoryBodySchema,
          response: { 201: inventoryItemSchema },
        },
      },
      async (request, reply) => {
        const item = await inventoryService.create(request.body);
        return reply.code(201).send(item);
      },
    );

    app.post<{ Params: { id: string }; Body: { quantity: number } }>(
      '/inventory/:id/restock',
      {
        schema: {
          headers: initiatorHeadersSchema,
          params: idParamsSchema,
          body: restockBodySchema,
          response: { 200: inventoryItemSchema },
        },
      },
      (request) => inventoryService.restock(request.params.id, request.body.quantity),
    );
  };
