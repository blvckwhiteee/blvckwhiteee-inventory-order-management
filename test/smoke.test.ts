import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { createContainer } from '../src/container';
import { createLogger } from '../src/utils/logger';

describe('Smoke Test', () => {
  it('should return status ok and propagate x-trace-id on /health', async () => {
    const app = buildApp(createContainer({ logger: createLogger({ level: 'silent' }) }));
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        'x-trace-id': 'smoke-test-trace-id',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-trace-id']).toBe('smoke-test-trace-id');
    expect(response.json()).toEqual({
      status: 'ok',
      traceId: 'smoke-test-trace-id',
    });
    await app.close();
  });
});
