import type { StepName } from '../../../contract/steps/steps';

/**
 * The turns of one drive that open the same step with no other step between. Created for a drive and never stored.
 * A turn that opens no step counts against the current step. A rebase, or another step, opens a new count.
 */
export class StepRow {
  private step: StepName | null = null;
  private turns = 0;
  /** The step whose next turn is a relaunch of a failed visit the launch count already holds. */
  private relaunching: StepName | null = null;
  private readonly launched = new Map<StepName, number>();

  constructor(private readonly max: number) {}

  /** Counts a turn for `step`; false when the step already had the most turns in a row. */
  take(step: StepName): boolean {
    if (this.relaunching === step) {
      this.relaunching = null;
      return true;
    }
    this.relaunching = null;
    if (this.step !== step) {
      this.step = step;
      this.turns = 1;
      return true;
    }
    if (this.turns >= this.max) return false;
    this.turns += 1;
    return true;
  }

  /** A taken rebase relaunches the run on a new head: a new count. */
  reset(): void {
    this.step = null;
    this.turns = 0;
    this.relaunching = null;
    // The rebase writes a new loop mark: the failed launches count again from the mark.
    this.launched.clear();
  }

  /** A failed visit of `step` runs again: its turn is counted by the failed launches alone, when its visit was stored since the last look. */
  relaunch(step: StepName, launches: number): void {
    const grew = launches > (this.launched.get(step) ?? 0);
    this.launched.set(step, launches);
    this.relaunching = grew ? step : null;
  }
}
