import type { WaitingPage } from './busy-marks';

export function timeoutError(): Error {
  return Object.assign(new Error('Timeout exceeded'), { name: 'TimeoutError' });
}

/**
 * A page for the waits of the settled rule, on jest's fake time (the spec calls `jest.useFakeTimers()`). Each script is
 * told by its name: it holds after `holdsAfter[name]` ms (at once when the name is not there, never when the value is
 * Infinity). A wait takes its time off the fake clock when it is asked for: it ends when the script holds, or with a
 * TimeoutError once the timeout has passed. `timeouts` records the timeout of each wait asked for. A single check
 * (`evaluate`) takes no fake time: it gives whether the script holds at once, and `checks` records the name of each. A
 * single check of a script named in `unanswered` never settles, as a page that does not answer.
 */
export function waitingPage(
  holdsAfter: Record<string, number> = {},
  unanswered: string[] = [],
): WaitingPage & { timeouts: number[]; checks: string[] } {
  const timeouts: number[] = [];
  const checks: string[] = [];
  return {
    timeouts,
    checks,
    evaluate: <R>(script: () => R | Promise<R>) => {
      checks.push(script.name);
      if (unanswered.includes(script.name)) {
        return new Promise<R>(() => undefined);
      }
      return Promise.resolve((holdsAfter[script.name] ?? 0) === 0) as unknown as Promise<R>;
    },
    waitForFunction: (script, _arg, options) => {
      timeouts.push(options.timeout);
      const after = holdsAfter[script.name] ?? 0;
      const spent = Math.min(after, options.timeout);
      if (spent > 0) {
        jest.advanceTimersByTime(spent);
      }
      return after <= options.timeout ? Promise.resolve() : Promise.reject(timeoutError());
    },
  };
}

/** Follows a promise on fake time, so a spec can tell that it is still pending before its time and done after. */
export function track<T>(promise: Promise<T>): { done(): boolean; value(): T | undefined } {
  let done = false;
  let value: T | undefined;
  void promise.then((result) => {
    done = true;
    value = result;
  });
  return { done: () => done, value: () => value };
}
