import type { RunStop } from '../../../agent/run/stop';
import type { PipelineResult } from '../../../core/errors/pipeline-result';
import type { RunOutcome } from '../../../core/errors/run-outcome';
import { refusedOutcome } from '../../../core/errors/run-outcome';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import { stopReaches } from '../../commands/halting/stop-close';
import { stoppedReason } from '../../../steps/step-error-end';
import type { RunDrives } from './drives';
import type { RunningInterrupt } from './running';

/** What a Stop found of the run's interrupts, read before it wakes them. */
interface Interrupts {
  /** An interrupt was stopping the step's containers when the Stop came. */
  readonly leaving: boolean;
  /** An interrupt of the run waited or held it when the Stop came. */
  readonly interrupted: boolean;
  readonly by?: string;
}

/** A person's Stop: it ends a run in a wait for good, and interrupts a running step through `RunningInterrupt`. */
export class StopInterrupt {
  constructor(
    private readonly runs: RunRepository,
    private readonly visits: VisitRepository,
    private readonly runStop: RunStop,
    private readonly drives: RunDrives,
    private readonly running: RunningInterrupt,
    private readonly keyError: (key: string) => PipelineResult | null,
  ) {}

  async stop(key: string, by?: string): Promise<RunOutcome> {
    const invalid = this.keyError(key);
    if (invalid) {
      return refusedOutcome(invalid);
    }
    const run = await this.runs.findRun(key);
    if (!run) {
      return { kind: 'refused', message: `${key} is missing` };
    }
    // A Stop ends every interrupt of the run as stopped, and marks a hold it finds as stopped, before anything else.
    const interrupts: Interrupts = {
      leaving: this.running.leaving(key) !== null,
      interrupted: this.running.interrupted(key),
      by,
    };
    this.running.wake(key);
    const unheld = await this.stopUnheld(key, run, interrupts);
    if (unheld) return unheld;
    if (!this.drives.claimed(key) && run.status !== 'running' && !this.runStop.halted(key)) {
      return run.status === 'done' ? { kind: 'done' } : { kind: 'stopped' };
    }
    // An interrupt that comes meanwhile waits until the Stop's last write has landed.
    return this.running.whileStopping(key, async () => {
      const stopped = await this.running.stopRunning(key, run, { by });
      if (stopped) return stopped;
      return this.storeLeft(run, by);
    });
  }

  /**
   * A Stop of a run that no drive holds: an interrupt that was stopping the step's containers writes their cleanup, and a
   * run in a wait or an interrupted run is stored at once. Returns null when the Stop has to go on to the drive.
   */
  private async stopUnheld(key: string, run: RunEntity, interrupts: Interrupts): Promise<RunOutcome | null> {
    const claimed = this.drives.claimed(key);
    if (interrupts.leaving && !claimed) {
      // The interrupt was still stopping the step's containers when no drive was left: the Stop writes their cleanup.
      await this.running.overtaken(key, run, interrupts.by);
      const outcome = await this.releaseStopped(run, interrupts.by);
      this.runStop.clear(key);
      return outcome;
    }
    if (await this.waitsUnheld(run)) {
      return this.releaseStopped(run, interrupts.by);
    }
    if (interrupts.interrupted && !claimed) {
      // The interrupt waits on a silent Docker or holds the run: no drive is left to end the step, so the Stop stores it now.
      const outcome = await this.releaseStopped(run, interrupts.by);
      this.runStop.clear(key);
      return outcome;
    }
    return null;
  }

  /**
   * The drive has left and no labeled container is listed. A step that closed into a wait is stopped too; a step that
   * closed on its own as done stays as it ended.
   */
  private async storeLeft(run: RunEntity, by?: string): Promise<RunOutcome> {
    const outcome = await this.releaseStopped(run, by);
    // The halt stays until the drive has left: a drive still holding the run reads it at its next check.
    if (!this.drives.claimed(run.key)) this.runStop.clear(run.key);
    return outcome;
  }

  /**
   * A run in any wait (an outside service, main, another task or its parts, a planner, a person) is stopped for good:
   * no wake, CI answer, main reading or merged dependency starts it, only a person's Resume does.
   */
  private async waitsUnheld(run: RunEntity): Promise<boolean> {
    return !this.drives.claimed(run.key) && run.status === 'waiting' && (await stopReaches(run, this.visits));
  }

  /**
   * Stores the run stopped, unless its step already ended it: a run that reads done, or already stopped, keeps what it
   * stored. The release writes against the attempt of the run the Stop read. When the step closed that attempt in the
   * meantime, the release writes nothing and returns the row the step left, so a row that still reads running, waiting
   * or failed is released once more from it, without a read of its own. Returns the outcome the Stop answers with.
   */
  private async releaseStopped(run: RunEntity, by?: string): Promise<RunOutcome> {
    const change = { status: 'stopped', reason: stoppedReason(by), stepStartedAt: null } as const;
    const first = storesStop(run.status) ? await this.runs.release(run, change) : run;
    const current = storesStop(first.status) ? await this.runs.release(first, change) : first;
    return current.status === 'done' ? { kind: 'done' } : { kind: 'stopped' };
  }
}

/** The statuses a Stop stores as stopped; a run its step ended as done, or stopped already, keeps its own record. */
function storesStop(status: RunEntity['status']): boolean {
  return status === 'running' || status === 'failed' || status === 'waiting';
}
