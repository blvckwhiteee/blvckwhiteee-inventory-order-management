import { describe, expect, it } from 'vitest';
import { createTestApp } from './helpers';

describe('Global error handler: unexpected errors', () => {
  it('answers 500 INTERNAL_SERVER_ERROR with a generic message and the traceId, without leaking details', async () => {
    const app = createTestApp();
    app.get('/probe/crash', async () => {
      throw new Error('secret connection string postgresql://admin:password@db');
    });

    const response = await app.inject({ method: 'GET', url: '/probe/crash' });
    await app.close();

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'Something went wrong',
      traceId: response.headers['x-trace-id'],
    });
    expect(response.body).not.toContain('secret');
  });
});
