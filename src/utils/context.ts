import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from './AppError';

export interface RequestContext {
  traceId: string;
  userId?: string;
}

export const SYSTEM_TRACE_ID = 'system';

export const contextStorage = new AsyncLocalStorage<RequestContext>();

export const getContext = (): RequestContext | undefined => contextStorage.getStore();

export const getTraceId = (): string => contextStorage.getStore()?.traceId ?? SYSTEM_TRACE_ID;

export const getUserId = (): string | undefined => contextStorage.getStore()?.userId;

/**
 * Runs `fn` without any request context. Socket/pool callbacks keep the context
 * of the request that created the socket forever, so events that do not belong
 * to a request (idle pool errors) must be logged through this helper.
 */
export const runOutsideRequest = <T>(fn: () => T): T => contextStorage.exit(fn);

export const requireUserId = (): string => {
  const userId = getUserId();
  if (!userId) {
    throw new AppError(400, 'x-user-id header is required', 'VALIDATION_ERROR');
  }
  return userId;
};
