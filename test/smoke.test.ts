import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { createContainer } from '../src/container';
import { createLogger } from '../src/utils/logger';
import { resolveAppVersion } from '../src/utils/version';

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
      status: 'broken',
      traceId,
      correlationId: 'smoke-test-trace-id',
    });
    await app.close();
  });

  describe('GET /ready', () => {
    const silentContainer = () => createContainer({ logger: createLogger({ level: 'silent' }) });

    it('returns 200 ready when the storage answers', async () => {
      const app = buildApp(silentContainer());
      const response = await app.inject({ method: 'GET', url: '/ready' });
      await app.close();

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ready', traceId: response.headers['x-trace-id'] });
    });

    it('returns 503 DATABASE_UNAVAILABLE with retry-after while the database is unreachable', async () => {
      const app = buildApp({
        ...silentContainer(),
        checkReadiness: async () => {
          throw new Error('Connection terminated unexpectedly');
        },
      });
      const response = await app.inject({ method: 'GET', url: '/ready' });
      await app.close();

      expect(response.statusCode).toBe(503);
      expect(response.headers['retry-after']).toBe('1');
      expect(response.json()).toEqual({
        error: 'DATABASE_UNAVAILABLE',
        message: 'Database is temporarily unavailable',
        traceId: response.headers['x-trace-id'],
      });
    });
  });

  describe('GET /version', () => {
    const versionOf = async (env: NodeJS.ProcessEnv, gitCommit?: string) => {
      const app = buildApp(createContainer({ logger: createLogger({ level: 'silent' }) }), {
        version: resolveAppVersion(env, () => gitCommit),
      });
      const response = await app.inject({ method: 'GET', url: '/version' });
      await app.close();
      expect(response.statusCode).toBe(200);
      return response.json().version;
    };

    it('defaults to "dev" when no build commit is known', async () => {
      expect(await versionOf({})).toBe('dev');
    });

    it('reports GIT_SHA from the image build arg', async () => {
      expect(await versionOf({ GIT_SHA: 'test123' }, 'local-sha')).toBe('test123');
    });

    it('skips the "dev" build-arg default and uses the platform commit (RENDER_GIT_COMMIT)', async () => {
      expect(await versionOf({ GIT_SHA: 'dev', RENDER_GIT_COMMIT: 'render-sha' })).toBe(
        'render-sha',
      );
    });

    it('falls back to APP_VERSION and then to the local git commit', async () => {
      expect(await versionOf({ APP_VERSION: 'v1.2.3' }, 'local-sha')).toBe('v1.2.3');
      expect(await versionOf({}, 'local-sha')).toBe('local-sha');
    });

    it('keeps the default for an app built without a version', async () => {
      const app = buildApp(createContainer({ logger: createLogger({ level: 'silent' }) }));
      const response = await app.inject({ method: 'GET', url: '/version' });
      await app.close();
      expect(response.json()).toEqual({ version: 'dev', traceId: response.headers['x-trace-id'] });
    });
  });

  it('reports the running version on /version', async () => {
    const app = buildApp(createContainer({ logger: createLogger({ level: 'silent' }) }), {
      version: 'abc1234',
    });

    const response = await app.inject({ method: 'GET', url: '/version' });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      version: 'abc1234',
      traceId: response.headers['x-trace-id'],
    });
  });
});
