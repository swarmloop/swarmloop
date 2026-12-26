import type { RunEntity } from '../../../history/entities';
import type { RunReads } from '../../../history/runs/reads/run-reads';

/**
 * The run row of one hop, read once for everyone who looks at it. What another writer can change meanwhile (the run's
 * status, a pending message, a planner's answer, a stop) is read again with fresh() at the moment it decides something.
 */
export class HopRun {
  private held: RunEntity | null | undefined;

  constructor(
    private readonly runs: Pick<RunReads, 'findRun'>,
    private readonly key: string,
  ) {}

  /** The row this hop already read, or the one read now when none was. */
  async row(): Promise<RunEntity | null> {
    if (this.held === undefined) this.held = await this.runs.findRun(this.key);
    return this.held;
  }

  /** The row read again in one query: what a decision on another writer's change rests on. Later row() calls share it. */
  async fresh(): Promise<RunEntity | null> {
    this.held = await this.runs.findRun(this.key);
    return this.held;
  }
}
