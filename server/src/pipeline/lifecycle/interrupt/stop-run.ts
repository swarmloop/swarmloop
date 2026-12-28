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
    if (await this.waitsUnheld(run)) {
      await this.releaseStopped(run, by);
      return { kind: 'stopped' };
    }
    if (!this.drives.claimed(key) && run.status !== 'running' && !this.runStop.halted(key)) {
      return run.status === 'done' ? { kind: 'done' } : { kind: 'stopped' };
    }
    const stopped = await this.running.stopRunning(key, run, { by });
    if (stopped) {
      return stopped;
    }
    // The driver has left and no labeled container is listed. A step that closed into a wait is stopped too; a step
    // that closed on its own as done stays as it ended.
    const fresh = await this.runs.findRun(key);
    if (fresh?.status === 'running' || fresh?.status === 'failed' || fresh?.status === 'waiting') {
      await this.runs.release(fresh, {
        status: 'stopped',
        reason: stoppedReason(by),
        stepStartedAt: null,
      });
    }
    // The halt stays until the drive has left: a drive still holding the run reads it at its next check.
    if (!this.drives.claimed(key)) this.runStop.clear(key);
    return fresh?.status === 'done' ? { kind: 'done' } : { kind: 'stopped' };
  }

  /**
   * A run in any wait (an outside service, main, another task or its parts, a planner, a person) is stopped for good:
   * no wake, CI answer, main reading or merged dependency starts it, only a person's Resume does.
   */
  private async waitsUnheld(run: RunEntity): Promise<boolean> {
    return !this.drives.claimed(run.key) && run.status === 'waiting' && (await stopReaches(run, this.visits));
  }

  private async releaseStopped(run: RunEntity, by?: string): Promise<void> {
    await this.runs.release(run, {
      status: 'stopped',
      reason: stoppedReason(by),
      stepStartedAt: null,
    });
  }
}
