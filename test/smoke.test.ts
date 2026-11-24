import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';

describe('Smoke Test', () => {
  it('should return status ok and propagate x-trace-id on /health', async () => {
    const app = buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        'x-trace-id': 'smoke-test-trace-id',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      traceId: 'smoke-test-trace-id',
    });
  });
});
