import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { haltReason } from '../../core/errors/halted-runs';

/** What feeding a tar needs of a docker child: SandboxService.spawnDocker's child has all of it. */
export interface TarChild {
  stdin: Writable | null;
  stderr: Readable | null;
  kill(): unknown;
  once(event: 'close', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
}

/** How a fed child ended: its exit code, all its error output and the failure of the tar stream, when it had one. */
interface TarFed {
  code: number | null;
  stderr: string;
  pipeError: Error | null;
}

/** The child did not end within its limit; it was killed and `stop` ran. */
export class TarFeedTimeout extends Error {}

/**
 * Feeds a tar stream to the stdin of a docker child and waits for it to end. At `limitMs` the child is killed and
 * `stop` runs (it removes what the child left), and the call rejects with TarFeedTimeout, so a child that never ends
 * never hangs its caller. An abort of `signal` (the run's halt) does the same and rejects with the halt's reason.
 * A child that cannot start rejects with its own error.
 */
export function feedTar(
  child: TarChild,
  tar: Readable,
  limitMs: number,
  stop: () => Promise<unknown>,
  signal?: AbortSignal,
): Promise<TarFed> {
  const { stdin } = child;
  if (!stdin) {
    return Promise.reject(new Error('the child has no input'));
  }
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderr += chunk.toString();
  });
  const piped = pipeline(tar, stdin).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
  );
  return new Promise<TarFed>((resolve, reject) => {
    let stopped = false;
    const settle = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const halt = (reason: Error): void => {
      stopped = true;
      settle();
      child.kill();
      stop().then(
        () => reject(reason),
        () => reject(reason),
      );
    };
    const onAbort = (): void => {
      if (signal) halt(haltReason(signal));
    };
    const timer = setTimeout(() => halt(new TarFeedTimeout()), limitMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
    }
    child.once('error', (error) => {
      if (stopped) {
        return;
      }
      settle();
      reject(error);
    });
    child.once('close', (code) => {
      settle();
      if (stopped) {
        return;
      }
      // A child that failed says why itself; its tar stream broke because it went away, so that is not waited for.
      void (code === 0 ? piped : Promise.resolve(null)).then((pipeError) => resolve({ code, stderr, pipeError }));
    });
  });
}
