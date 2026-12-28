/** Which runs the user asked to stop. Code outside the agent layer reads it through this port. */
export abstract class HaltedRuns {
  /** The signal a wait of the run holds: it aborts with the halt's reason when the run is halted. */
  abstract signal(key: string): AbortSignal;
  abstract halted(key: string): boolean;
  /** The halt of a run, with the Stop that asked for it when one did; null while the run is not halted. */
  abstract haltOf(key: string): { stop: { by?: string } | null } | null;
  /** Calls `listener` with the key each time a run is halted. */
  abstract onHalted(listener: (key: string) => void): void;
}

/** The reason an aborted halt signal carries: a StepStopped for a halt of a run. */
export function haltReason(signal: AbortSignal): Error {
  return signal.reason as Error;
}

/**
 * Rejects with the halt's reason as soon as the signal aborts, at once when it already has. The shared promise is never
 * cancelled: it keeps running for the other waits that hold it.
 */
export function untilHalted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(haltReason(signal));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
