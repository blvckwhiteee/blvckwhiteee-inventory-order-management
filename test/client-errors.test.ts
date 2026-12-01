import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { AppError } from '../src/utils/AppError';
import { createTestApp } from './helpers';

describe('Client errors use the codes from spec.md', () => {
  let app: App;

  beforeEach(() => {
    app = createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 400 VALIDATION_ERROR for malformed JSON', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/inventory',
      headers: { 'content-type': 'application/json', 'x-trace-id': 'trace-bad-json' },
      payload: '{"sku": "A", ',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: 'VALIDATION_ERROR',
      traceId: response.headers['x-trace-id'],
    });
    expect(response.headers['x-correlation-id']).toBe('trace-bad-json');
  });

  it('returns 400 VALIDATION_ERROR for an empty JSON body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/inventory',
      headers: { 'content-type': 'application/json' },
      payload: '',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
  });

  it('returns 415 UNSUPPORTED_MEDIA_TYPE for a non-JSON content-type', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/inventory',
      headers: { 'content-type': 'application/xml' },
      payload: '<item/>',
    });

    expect(response.statusCode).toBe(415);
    expect(response.json()).toMatchObject({ error: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('uses INTERNAL_SERVER_ERROR as the default AppError code', () => {
    expect(new AppError(500, 'boom').code).toBe('INTERNAL_SERVER_ERROR');
  });
});
