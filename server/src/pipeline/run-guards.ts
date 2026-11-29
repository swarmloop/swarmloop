import { Injectable } from '@nestjs/common';
import type { StepName } from '../contract/steps';
import { DocumentRepository } from '../history/document.repository';
import type { RunEntity } from '../history/entities';
import { RunRepository } from '../history/run.repository';
import { SpendLimit } from '../steps/shared/spend-limit';
import { stopEnd } from './stop-end';
import { DiskGuard } from './disk-guard';
import { WorkspaceGuard, workspaceBlock } from './workspace-guard';

/** What stops a step from starting: a workspace or disk that cannot be made ready. The spend limit is the door's. */
@Injectable()
export class RunGuards {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly limit: SpendLimit,
    private readonly workspace: WorkspaceGuard,
    private readonly disk: DiskGuard,
  ) {}

  /** Whether the run's spend is under MAX_RUN_USD. */
  async underSpendLimit(run: Pick<RunEntity, 'id'>): Promise<boolean> {
    return (await this.limit.overLimit(run)) === null;
  }

  /** Releases the run on a step, waiting on a person or failed by the table of waits, with the reason a person reads. */
  async block(run: RunEntity, step: StepName, code: string, message: string): Promise<void> {
    await this.runs.release(run, { ...stopEnd(code, message), currentStep: step, stepStartedAt: null });
  }

  /**
   * Brings the worktrees of the run back and checks the disk, before the step mounts anything. A run that cannot
   * go on is blocked on the step it was about to start, and the message says why.
   */
  async workspaceStop(key: string, step: StepName): Promise<string | null> {
    const run = step === 'done' ? null : await this.runs.findRun(key);
    if (!run) {
      return null;
    }
    try {
      await this.workspace.ensure(run);
      await this.disk.check(run, step);
      return null;
    } catch (error) {
      const block = workspaceBlock(error);
      if (!block) {
        throw error;
      }
      await this.block(run, step, block.code, block.message);
      await this.documents.putDocument(run, 'error', `${block.message}\n`);
      return block.message;
    }
  }
}
