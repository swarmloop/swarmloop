import { haltReason } from '../../../core/errors/halted-runs';

/** A fixed list of ports, each held by one lease at a time. A caller that finds none held waits for a release, in order. */
export class PortPool {
  private readonly held = new Set<number>();
  private readonly waiting: ((port: number) => void)[] = [];

  constructor(private readonly ports: number[]) {}

  /**
   * The lowest port nobody holds, or, once every port is held, the next one freed. A waiter the signal aborts leaves the
   * queue and rejects with the halt's reason, so a later release never hands it a port.
   */
  take(signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) {
      return Promise.reject(haltReason(signal));
    }
    const port = this.lowestFree();
    if (port !== undefined) {
      this.held.add(port);
      return Promise.resolve(port);
    }
    return new Promise((resolve, reject) => {
      const waiter = (granted: number): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve(granted);
      };
      const onAbort = (): void => {
        this.waiting.splice(this.waiting.indexOf(waiter), 1);
        reject(haltReason(signal as AbortSignal));
      };
      this.waiting.push(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Frees the port, and hands the lowest free port to the first caller that waits. */
  free(port: number): void {
    this.held.delete(port);
    const next = this.waiting.shift();
    if (next) {
      const lowest = this.lowestFree();
      if (lowest !== undefined) {
        this.held.add(lowest);
        next(lowest);
      }
    }
  }

  private lowestFree(): number | undefined {
    return this.ports.filter((port) => !this.held.has(port)).sort((a, b) => a - b)[0];
  }
}
