/** The time the waits of one settled check share: what is left of one limit, counted from the start of the check. */
export interface WaitBudget {
  limitMs: number;
  /** The milliseconds left, never below 0. */
  leftMs(): number;
}

/**
 * How long before a test's own deadline a budget ends, as SETTLE_LIMIT_MS sits just under jest's timeout. The reads that
 * follow a spent budget (each held to READ_FLOOR_MS at the most) and the thrown line fit in it, so the test's limit
 * never closes the page under a wait that has not reported.
 */
export const TEST_DEADLINE_MARGIN_MS = 2_000;

/** The least a read after a spent budget is given, so that it can answer at all. */
export const READ_FLOOR_MS = 500;

interface BudgetOptions {
  /** The `performance.now` time the test that owns the check gives up at; Infinity or unset for a check with no test. */
  endsAt?: number;
  now?: () => number;
}

/**
 * Starts a budget of `limitMs`, cut to what is left of the test's time less TEST_DEADLINE_MARGIN_MS when `endsAt` is
 * given. It reads `performance.now` because the contract has no Clock (it imports only its own files, and it runs in the
 * renderer and the dashboard) and the lint bans `Date.now`.
 */
export function startBudget(limitMs: number, options: BudgetOptions = {}): WaitBudget {
  const { endsAt = Infinity, now = () => performance.now() } = options;
  const start = now();
  const limit = Math.max(0, Math.floor(Math.min(limitMs, endsAt - TEST_DEADLINE_MARGIN_MS - start)));
  return { limitMs: limit, leftMs: () => Math.max(0, limit - (now() - start)) };
}

type Read<T> = { answered: true; value: T } | { answered: false; waitedMs: number };

/**
 * Gives what `work` answers, or that it did not answer within `limitMs`, with the time it waited. Its timer is cleared
 * before it returns. An answer that arrives after the limit is given to `late`, for work that must be closed. A limit
 * that is not finite (Infinity) means no limit and starts no timer, as Node fires a timer of more than 2^31-1 ms at once.
 */
export async function answerWithin<T>(
  work: () => Promise<T>,
  limitMs: number,
  late?: (value: T) => void,
): Promise<Read<T>> {
  if (!Number.isFinite(limitMs)) {
    return { answered: true, value: await work() };
  }
  const waitedMs = Math.max(limitMs, 0);
  const running = work();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ranOut = new Promise<Read<T>>((resolve) => {
    timer = setTimeout(() => resolve({ answered: false, waitedMs }), waitedMs);
  });
  try {
    const read = await Promise.race([running.then((value): Read<T> => ({ answered: true, value })), ranOut]);
    if (!read.answered && late) {
      void running.then(late, () => undefined);
    }
    return read;
  } finally {
    clearTimeout(timer);
  }
}

/** The answer of a read within what the budget leaves, at least READ_FLOOR_MS (see answerWithin). */
export function readWithin<T>(budget: WaitBudget, read: () => Promise<T>): Promise<Read<T>> {
  return answerWithin(read, Math.max(budget.leftMs(), READ_FLOOR_MS));
}
