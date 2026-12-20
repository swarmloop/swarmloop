import { ApiError } from './api';

const RETRIES = 3;
const RETRY_DELAY_CAP_MS = 30_000;

/** A busy server is retried for as long as it stays busy; any other error gets three more tries. */
const retry = (failureCount: number, error: Error): boolean =>
  (error instanceof ApiError && error.busy) || failureCount < RETRIES;

const retryDelay = (attempt: number): number => Math.min(1000 * 2 ** attempt, RETRY_DELAY_CAP_MS);

/** A page reads when it opens, when a folded part opens and after a reconnect; coming back to the tab reads nothing. */
export const queryDefaults = { retry, retryDelay, refetchOnWindowFocus: false };
