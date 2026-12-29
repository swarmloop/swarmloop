import { untilSignal } from '../../../core/errors/halted-runs';
import { haltSignal } from '../../../core/runtime/halt-scope';

/** Keeps admission and launch on one reading of Docker's cores until all checks using it have left the line. */
export class CheckCapacity {
  private users = 0;
  private reading: Promise<void> | undefined;
  private known: { cpus: number | undefined } | undefined;

  constructor(private readonly readCores?: () => Promise<{ cpus: number } | undefined>) {}

  /** Waits for the reading; a halt ends this caller's wait, and the reading goes on for the others that hold it. */
  enter(signal: AbortSignal | undefined = haltSignal()): Promise<void> {
    this.users += 1;
    this.reading ??= (this.readCores?.() ?? Promise.resolve(undefined)).then((machine) => {
      this.known = { cpus: machine?.cpus };
    });
    return untilSignal(this.reading, signal);
  }

  /** The cores Docker has, or undefined when they are unknown. */
  cpus(): number | undefined {
    return this.known?.cpus;
  }

  leave(): void {
    this.users -= 1;
    if (this.users === 0) {
      this.reading = undefined;
      this.known = undefined;
    }
  }
}
