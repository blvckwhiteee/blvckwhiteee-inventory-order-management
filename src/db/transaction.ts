export interface ITransactionManager {
  /**
   * Runs `work` atomically: either every write inside it is committed or none is.
   * Nested calls join the outer transaction.
   */
  run<T>(work: () => Promise<T>): Promise<T>;
}
