export interface RetryOptions {
  /** Number of additional attempts after the first one. */
  retries: number;
  baseDelayMs: number;
  isRetryable: (error: unknown) => boolean;
  onRetry?: (error: unknown, attempt: number) => void;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retries `operation` with exponential backoff and jitter while the error is retryable. */
export const withRetry = <T>(operation: () => Promise<T>, options: RetryOptions): Promise<T> => {
  const attempt = (attemptNumber: number): Promise<T> =>
    operation().catch(async (error: unknown) => {
      if (attemptNumber > options.retries || !options.isRetryable(error)) {
        throw error;
      }
      options.onRetry?.(error, attemptNumber);
      const backoff = options.baseDelayMs * 2 ** (attemptNumber - 1);
      await sleep(backoff + Math.random() * options.baseDelayMs);
      return attempt(attemptNumber + 1);
    });

  return attempt(1);
};
