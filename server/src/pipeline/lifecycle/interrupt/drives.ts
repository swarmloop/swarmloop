import type { RunRepository } from '../../../history/runs/run.repository';

/** The runs a drive holds: a start claims its run until its drive has left. */
export class RunDrives {
  private readonly inflight = new Set<string>();

  constructor(private readonly runs: RunRepository) {}

  claim(key: string): void {
    this.inflight.add(key);
  }

  claimed(key: string): boolean {
    return this.inflight.has(key);
  }

  release(key: string): void {
    this.inflight.delete(key);
    // The run list shows a held run as running: when the hold ends, what the row says shows again.
    this.runs.notify(key);
  }
}
