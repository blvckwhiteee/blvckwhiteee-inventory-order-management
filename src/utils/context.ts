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

export const requireUserId = (): string => {
  const userId = getUserId();
  if (!userId) {
    throw new AppError(400, 'x-user-id header is required', 'VALIDATION_ERROR');
  }
  return userId;
};
