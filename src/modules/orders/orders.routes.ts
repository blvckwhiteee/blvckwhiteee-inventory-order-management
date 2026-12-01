import type { FastifyPluginAsync } from 'fastify';
import type { StockReservation } from '../inventory/inventory.types';
import type { OrdersService } from './orders.service';

const userHeadersSchema = {
  type: 'object',
  required: ['x-user-id'],
  properties: {
    'x-user-id': { type: 'string', format: 'uuid' },
  },
} as const;

const createOrderHeadersSchema = {
  type: 'object',
  required: ['x-user-id', 'idempotency-key'],
  properties: {
    'x-user-id': { type: 'string', format: 'uuid' },
    'idempotency-key': { type: 'string', minLength: 8, maxLength: 128 },
  },
} as const;

const createOrderBodySchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        required: ['inventoryId', 'quantity'],
        additionalProperties: false,
        properties: {
          inventoryId: { type: 'string', format: 'uuid' },
          quantity: { type: 'integer', minimum: 1 },
        },
      },
    },
  },
} as const;

const orderSchema = {
  type: 'object',
  required: ['id', 'userId', 'status', 'createdAt', 'items'],
  properties: {
    id: { type: 'string' },
    userId: { type: 'string' },
    status: { type: 'string' },
    createdAt: { type: 'string', format: 'date-time' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['inventoryId', 'sku', 'name', 'quantity'],
        properties: {
          inventoryId: { type: 'string' },
          sku: { type: 'string' },
          name: { type: 'string' },
          quantity: { type: 'integer' },
        },
      },
    },
  },
} as const;

interface CreateOrderRoute {
  Headers: { 'idempotency-key': string };
  Body: { items: StockReservation[] };
}

interface GetOrderRoute {
  Params: { id: string };
}

export const ordersRoutes =
  (ordersService: OrdersService): FastifyPluginAsync =>
  async (app) => {
    app.post<CreateOrderRoute>(
      '/orders',
      {
        schema: {
          headers: createOrderHeadersSchema,
          body: createOrderBodySchema,
          response: { 200: orderSchema, 201: orderSchema },
        },
      },
      async (request, reply) => {
        const { order, replayed } = await ordersService.createOrder(
          request.headers['idempotency-key'],
          request.body.items,
        );
        return reply.code(replayed ? 200 : 201).send(order);
      },
    );

    app.get(
      '/orders',
      {
        schema: {
          headers: userHeadersSchema,
          response: { 200: { type: 'array', items: orderSchema } },
        },
      },
      () => ordersService.list(),
    );

    app.get<GetOrderRoute>(
      '/orders/:id',
      {
        schema: {
          headers: userHeadersSchema,
          params: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string', format: 'uuid' } },
          },
          response: { 200: orderSchema },
        },
      },
      (request) => ordersService.getById(request.params.id),
    );

    app.post<GetOrderRoute>(
      '/orders/:id/cancel',
      {
        schema: {
          headers: userHeadersSchema,
          params: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string', format: 'uuid' } },
          },
          response: { 200: orderSchema },
        },
      },
      (request) => ordersService.cancelOrder(request.params.id),
    );
  };
