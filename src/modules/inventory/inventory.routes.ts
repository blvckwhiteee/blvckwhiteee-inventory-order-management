import type { FastifyPluginAsync } from 'fastify';
import {
  CATALOG_PAGE_LIMIT,
  type CatalogQuery,
  type CreateInventoryItemInput,
  type InventoryService,
} from '@iom/inventory';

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

const catalogQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: CATALOG_PAGE_LIMIT.max,
      default: CATALOG_PAGE_LIMIT.default,
    },
    after: { type: 'string', minLength: 1, maxLength: 64 },
  },
} as const;

const catalogPageSchema = {
  type: 'object',
  required: ['items', 'nextCursor'],
  properties: {
    items: { type: 'array', items: inventoryItemSchema },
    nextCursor: { type: ['string', 'null'] },
  },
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
    app.get<{ Querystring: CatalogQuery }>(
      '/inventory',
      { schema: { querystring: catalogQuerySchema, response: { 200: catalogPageSchema } } },
      (request) => inventoryService.listCatalog(request.query),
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
