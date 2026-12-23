/** The time the waits of one settled check share: what is left of one limit, counted from the start of the check. */
export interface WaitBudget {
  limitMs: number;
  /** The milliseconds left, never below 0. */
  leftMs(): number;
}

/**
 * Starts a budget of `limitMs`. It reads `performance.now` because the contract has no Clock (it imports only its own
 * files, and it runs in the renderer and the dashboard) and the lint bans `Date.now`.
 */
export function startBudget(limitMs: number, now: () => number = () => performance.now()): WaitBudget {
  const start = now();
  return { limitMs, leftMs: () => Math.max(0, limitMs - (now() - start)) };
}
