import { AsyncLocalStorage } from 'async_hooks';
import { untilHalted } from '../errors/halted-runs';

const storage = new AsyncLocalStorage<AbortSignal>();

/** Runs `fn` with `signal` as the halt the waits inside it hear: the network calls and the retry sleeps of a step. */
export function runInHaltScope<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return storage.run(signal, fn);
}

/** The halt signal of the step that runs now, or undefined outside a step. */
export function haltSignal(): AbortSignal | undefined {
  return storage.getStore();
}

/** Runs `fn` with no halt signal, so the work it starts is not cut by the halt of the step that started it. */
export function outsideHaltScope<T>(fn: () => T): T {
  return storage.exit(fn);
}

/** Waits for a shared promise until the step that waits is halted. Outside a step it is the promise itself. */
export function untilScopeHalted<T>(promise: Promise<T>): Promise<T> {
  const signal = haltSignal();
  return signal ? untilHalted(promise, signal) : promise;
}
