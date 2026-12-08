import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { createContainer } from '../src/container';
import { createLogger } from '../src/utils/logger';

describe('Smoke Test', () => {
  it('returns status ok, a server traceId and propagates x-trace-id as correlationId on /health', async () => {
    const app = buildApp(createContainer({ logger: createLogger({ level: 'silent' }) }));
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        'x-trace-id': 'smoke-test-trace-id',
      },
    });

    expect(response.statusCode).toBe(200);
    const traceId = response.headers['x-trace-id'];
    expect(traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers['x-correlation-id']).toBe('smoke-test-trace-id');
    expect(response.json()).toEqual({
      status: 'ok',
      traceId,
      correlationId: 'smoke-test-trace-id',
    });
    await app.close();
  });
});
