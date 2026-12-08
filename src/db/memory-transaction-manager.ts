import { AsyncLocalStorage } from 'node:async_hooks';
import type { InMemoryStore } from './memory-store';
import type { ITransactionManager } from './transaction';

/**
 * Prototype transactions: runs one transaction at a time and restores the
 * store snapshot if the work fails.
 */
export class InMemoryTransactionManager implements ITransactionManager {
  private readonly activeTransaction = new AsyncLocalStorage<true>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: InMemoryStore) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.activeTransaction.getStore()) {
      return work();
    }

    const result = this.queue.then(() => {
      const restore = this.store.snapshot();
      return this.activeTransaction.run(true, work).catch((error: unknown) => {
        restore();
        throw error;
      });
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
}
