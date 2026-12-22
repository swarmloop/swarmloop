import { backgroundWork } from '../core/runtime/background-work';

/** Just under the test timeout of server/jest.config.js, which counts from the start of each test. */
const SETTLE_LIMIT_MS = 19000;

// Captured when this module loads, before a spec fakes timers, so a fake clock never delays or ends the limit.
const realSetTimeout = setTimeout;

/** Resolves once the real time `ms` has passed; the timer does not keep the process alive. */
function limit(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    realSetTimeout(resolve, ms).unref();
  });
}

let giveUp = limit(SETTLE_LIMIT_MS);

/** Starts the limit that the waits of a test count from. server/jest.test-start.js calls it before each test. */
export function markTestStart(limitMs: number = SETTLE_LIMIT_MS): void {
  giveUp = limit(limitMs);
}

/**
 * Resolves when the register holds no work. When the test's limit runs out while work is left, it rejects with the
 * owners left, so a hung wait names its cause before Jest times the test out.
 */
export function settleAll(): Promise<void> {
  return backgroundWork.settled(giveUp);
}
