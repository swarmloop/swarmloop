import type { RunStop } from '../../../agent/run/stop';
import type { RunRepository } from '../../../history/runs/run.repository';

interface Drive {
  readonly left: Promise<void>;
  readonly leave: () => void;
}

/** The runs a drive holds: a start claims its run until its drive has left, and the claim's end is the drive's promise. */
export class RunDrives {
  private readonly inflight = new Map<string, Drive>();

  constructor(
    private readonly runs: RunRepository,
    private readonly runStop: RunStop,
  ) {}

  claim(key: string): void {
    let leave: () => void = () => undefined;
    const left = new Promise<void>((resolve) => {
      leave = resolve;
    });
    this.inflight.set(key, { left, leave });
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

  /** The drive has left: its halt is cleared, so no later step meets it, and the run's list shows what the row says again. */
  release(key: string): void {
    const drive = this.inflight.get(key);
    this.inflight.delete(key);
    this.runStop.clear(key);
    this.runs.notify(key);
    drive?.leave();
  }
}
