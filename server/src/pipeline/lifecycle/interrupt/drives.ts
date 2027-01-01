import { Logger } from '@nestjs/common';
import type { RunStop } from '../../../agent/run/stop';
import type { RunRepository } from '../../../history/runs/run.repository';

interface Drive {
  readonly left: Promise<void>;
  readonly leave: () => void;
}

/** The runs a drive holds: a start claims its run until its drive has left, and the claim's end is the drive's promise. */
export class RunDrives {
  private readonly inflight = new Map<string, Drive>();
  private readonly logger = new Logger('RunDrives');

  constructor(
    private readonly runs: RunRepository,
    private readonly runStop: RunStop,
  ) {}

  /** The claim is set at once; the promise ends when the run's current step reads running. A failed write is logged. */
  claim(key: string): Promise<void> {
    let leave: () => void = () => undefined;
    const left = new Promise<void>((resolve) => {
      leave = resolve;
    });
    this.inflight.set(key, { left, leave });
    return this.runs.hold(key).catch((error: unknown) => this.logFailure(key, 'take', error));
  }

  claimed(key: string): boolean {
    return this.inflight.has(key);
  }

  /** The keys of the runs a drive holds now. */
  keys(): string[] {
    return [...this.inflight.keys()];
  }

  /** Resolves when the key's drive leaves, at once when no drive holds the key. */
  left(key: string): Promise<void> {
    return this.inflight.get(key)?.left ?? Promise.resolve();
  }

  private logFailure(key: string, what: string, error: unknown): void {
    this.logger.error(
      `${key} could not ${what} its step row: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  /** The drive has left: its halt is cleared, so no later step meets it, and the run's list shows what the row says again. */
  async release(key: string): Promise<void> {
    const drive = this.inflight.get(key);
    // The drive stays claimed until the let-go is written, so no new take of the key can be overwritten by it.
    if (drive) await this.runs.letGo(key).catch((error: unknown) => this.logFailure(key, 'let go', error));
    this.inflight.delete(key);
    this.runStop.clear(key);
    this.runs.notify(key);
    drive?.leave();
  }
}
