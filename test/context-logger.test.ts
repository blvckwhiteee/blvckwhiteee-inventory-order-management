import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { createContainer } from '../src/container';
import { createLogger } from '../src/utils/logger';
import { AppError } from '../src/utils/AppError';

interface LogLine {
  level: number;
  msg: string;
  traceId?: string;
  userId?: string;
}

const setup = () => {
  const lines: LogLine[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: { write: (chunk: string) => lines.push(JSON.parse(chunk) as LogLine) },
  });
  const container = createContainer({ logger });
  const app = buildApp(container);
  return { app, container, lines };
};

describe('Context-bound logger', () => {
  it('adds traceId and userId from AsyncLocalStorage to every request log line', async () => {
    const { app, container, lines } = setup();
    app.post('/probe', async () => {
      await container.ordersService.createOrder('user-1', []);
    });

    const response = await app.inject({
      method: 'POST',
      url: '/probe',
      headers: { 'x-trace-id': 'trace-123', 'x-user-id': 'user-1' },
    });
    await app.close();

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'INSUFFICIENT_STOCK', traceId: 'trace-123' });

    const requestLines = lines.filter((line) => line.traceId !== 'system');
    expect(requestLines.map((line) => line.msg)).toEqual([
      'incoming request',
      'create order requested',
      'reserve stock requested',
      'business logic error',
      'request completed',
    ]);
    for (const line of requestLines) {
      expect(line).toMatchObject({ traceId: 'trace-123', userId: 'user-1' });
    }
  });

  it('generates a traceId when the header is missing or unsafe and returns it to the client', async () => {
    const { app, lines } = setup();
    app.get('/fail', async () => {
      throw new AppError(404, 'Not found', 'NOT_FOUND');
    });

    const response = await app.inject({
      method: 'GET',
      url: '/fail',
      headers: { 'x-trace-id': 'bad value\nwith newline' },
    });
    await app.close();

    const traceId = response.headers['x-trace-id'];
    expect(traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.json()).toMatchObject({ error: 'NOT_FOUND', traceId });
    const requestLines = lines.filter((line) => line.traceId !== 'system');
    expect(requestLines.length).toBeGreaterThanOrEqual(3);
    for (const line of requestLines) {
      expect(line.traceId).toBe(traceId);
      expect(line.userId).toBeUndefined();
    }
  });

  it('marks log lines written outside a request with traceId "system"', () => {
    const { container, lines } = setup();
    container.logger.info('startup');

    expect(lines.at(-1)).toMatchObject({ msg: 'startup', traceId: 'system' });
  });
});
