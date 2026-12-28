import type { RunStop } from '../../../agent/run/stop';
import type { Clock } from '../../../core/clock';
import type { PipelineResult } from '../../../core/errors/pipeline-result';
import type { AppConfig } from '../../../config/env/env';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import { closeStopped } from '../../commands/halting/stop-close';
import { STOP_CLEANUP } from '../../commands/halting/stopped-cleanup';
import type { RunDrives } from './drives';

/** Interrupts a running step: stops its containers and waits for its drive to leave, then stores the run stopped if it cannot. */
export class RunningInterrupt {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly visits: VisitRepository,
    private readonly clock: Clock,
    private readonly sandbox: SandboxService,
    private readonly config: AppConfig,
    private readonly runStop: RunStop,
    private readonly drives: RunDrives,
  ) {}

  /** Interrupts the run's step. A Stop passes `stop` with who asked; any other interrupt passes none and records no Stop. */
  async stopRunning(key: string, run: RunEntity, stop?: { by?: string }): Promise<PipelineResult | null> {
    if (!this.drives.claimed(key) && run.status !== 'running' && !this.runStop.halted(key)) {
      return null;
    }
    this.runStop.halt(key, stop);
    const first = await this.stopContainers(key, run);
    const idle = await this.untilIdle(key);
    // The driver may have started a container before it saw the intent: list again now that it has left.
    const silent = first === 'unknown' || (idle && (await this.stopContainers(key, run)) === 'unknown');
    if (idle && !silent) return null;
    return this.closeUnconfirmed(key, run, silent, stop?.by);
  }

  private stopContainers(key: string, run: RunEntity): Promise<'gone' | 'unknown'> {
    return this.sandbox.stopRun(key, run.currentStep, this.config.env.STOP_GRACE_S);
  }

  /**
   * Docker did not answer or the driver has not left: the attempt closes as a killed visit and the run is stored
   * STOPPED. A Docker that did not answer leaves a stop_cleanup document, which the reconciler works off.
   */
  private async closeUnconfirmed(
    key: string,
    run: RunEntity,
    silent: boolean,
    by?: string,
  ): Promise<PipelineResult | null> {
    if (silent) await this.documents.putDocument(run, STOP_CLEANUP, run.currentStep);
    const fresh = await this.runs.findRun(key);
    if (fresh?.status !== 'running') return null;
    await closeStopped(this.visits, this.clock, fresh, by);
    return { exitCode: 0, message: `${key} stopped` };
  }

  private untilIdle(key: string): Promise<boolean> {
    const deadline = this.clock.now() + 20_000;
    return new Promise((resolve) => {
      const tick = (): void => {
        if (!this.drives.claimed(key)) {
          resolve(true);
          return;
        }
        if (this.clock.now() >= deadline) {
          resolve(false);
          return;
        }
        setTimeout(tick, 200);
      };
      tick();
    });
  }
}
