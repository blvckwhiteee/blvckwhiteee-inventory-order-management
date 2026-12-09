import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/utils/logger';
import { createShutdown, type ShutdownDeps } from '../src/utils/shutdown';

const setup = (overrides: Partial<ShutdownDeps> = {}) => {
  const calls: string[] = [];
  const deps: ShutdownDeps = {
    closeServer: vi.fn(async () => {
      calls.push('closeServer');
    }),
    disconnect: vi.fn(async () => {
      calls.push('disconnect');
    }),
    logger: createLogger({ level: 'silent' }),
    exit: vi.fn((code: number) => {
      calls.push(`exit:${code}`);
    }),
    timeoutMs: 1_000,
    ...overrides,
  };
  return { calls, deps, shutdown: createShutdown(deps) };
};

describe('graceful shutdown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes the server first, then the database pool, then exits with 0', async () => {
    const { calls, shutdown } = setup();

    await shutdown('SIGTERM');

    expect(calls).toEqual(['closeServer', 'disconnect', 'exit:0']);
  });

  it('ignores a second signal while the first shutdown is running', async () => {
    const { calls, deps, shutdown } = setup();

    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);

    expect(deps.closeServer).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['closeServer', 'disconnect', 'exit:0']);
  });

  it('exits with 1 and keeps the pool open when closing the server fails', async () => {
    const { calls, deps, shutdown } = setup({
      closeServer: vi.fn(async () => {
        throw new Error('close failed');
      }),
    });

    await shutdown('SIGTERM');

    expect(deps.disconnect).not.toHaveBeenCalled();
    expect(calls).toEqual(['exit:1']);
  });

  it('forces exit 1 when in-flight requests do not finish within timeoutMs', () => {
    vi.useFakeTimers();
    const { deps, shutdown } = setup({ closeServer: () => new Promise<void>(() => {}) });

    void shutdown('SIGTERM');
    vi.advanceTimersByTime(999);
    expect(deps.exit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(deps.exit).toHaveBeenCalledTimes(1);
    expect(deps.exit).toHaveBeenCalledWith(1);
  });
});
