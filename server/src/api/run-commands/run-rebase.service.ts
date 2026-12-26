import { ConflictException, Injectable } from '@nestjs/common';
import { isHostOutage } from '../../core/errors/swarmloop-error';
import { RunRef } from '../../contract/api';
import { isEpic } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { refusedAsBusy, runBusy } from '../../history/commands/run-busy';
import { DocumentRepository } from '../../history/documents/document.repository';
import { stepRuns } from '../../contract/states/waits';
import { WorkspaceGuard } from '../../pipeline/lifecycle/workspace-guard';
import { PipelineService } from '../../pipeline/pipeline.service';
import { RunRebase } from '../../steps/run-rebase';
import { RunMoves } from '../../steps/shared/base-moves/run-moves';
import { EpicTasksMove } from '../../steps/shared/epics/epic-tasks-move';
import { epicMovedNote } from '../../steps/implement/split/rebase';
import { queuePendingRebase } from '../../pipeline/lifecycle/pending-rebase';
import { RunCommandsService } from './run-commands.service';

type RebaseNext = 'resume' | 'start' | 'stay' | 'resolve';

const MACHINE = { by: 'machine', level: null } as const;

@Injectable()
export class RunRebaseService {
  constructor(
    private readonly action: RunRebase,
    private readonly pipeline: PipelineService,
    private readonly commands: RunCommandsService,
    private readonly runs: RunRepository,
    private readonly workspace: WorkspaceGuard,
    private readonly tasksMove: EpicTasksMove,
    private readonly documents: DocumentRepository,
    private readonly moves: RunMoves,
  ) {}

  /**
   * `main` is the machine bringing a new green main into an epic: its open subtasks follow the epic's new tip.
   * `keepsWait` is a parent moving a subtask that waits on a question or a sibling: it is moved and starts nothing.
   * A part whose step runs when its move runs keeps its tree: the move, with its `note`, becomes its pending
   * rebase, taken before its next step.
   */
  async rebase(
    key: string,
    byParent = false,
    main?: string,
    keepsWait = false,
    hostConflict: string | null = null,
    note?: string,
  ): Promise<RunRef> {
    const run = await this.runs.findRun(key);
    const stepping = this.moves.stepping(key);
    if (run && byParent && (this.worksNow(run) || stepping)) {
      await queuePendingRebase(this.documents, run, note ?? epicMovedNote());
      return { key, status: storedState(run).state };
    }
    // Any other sender is refused as a running run is: the key goes free and the sender tries again.
    if (run && stepping) throw runBusy(key, run);
    // A cleaned run gets its worktrees back before they are rebased.
    if (run) await this.workspace.ensureForRequest(run);
    const next = await this.rebaseOrConflict(key, byParent, main !== undefined, keepsWait, hostConflict);
    // An epic whose rebase conflicted moves none: the end of its resolution round moves them.
    if (run && isEpic(run) && next !== 'resolve') await this.tasksMove.move(run);
    if (next === 'stay') return { key, status: await this.stayedState(key) };
    // A parent's or main's rebase of an idle task is the machine's start; a person's rebase keeps the default.
    return this.goOn(key, next, byParent || main !== undefined);
  }

  /** Resumes or starts the run on the moved tree. */
  private async goOn(key: string, next: RebaseNext, machine: boolean): Promise<RunRef> {
    try {
      if (next === 'resume') return await this.commands.resume(key, undefined, machine ? MACHINE : undefined);
      return this.commands.accepted(
        key,
        await (machine ? this.pipeline.startDetached(key, { startBy: MACHINE.by }) : this.pipeline.startDetached(key)),
      );
    } catch (error) {
      // The run's own drive is in flight: it waits for the move and runs on the moved tree.
      if (refusedAsBusy(error)) return { key, status: 'started' };
      throw error;
    }
  }

  private worksNow(run: RunEntity): boolean {
    const { state, reason } = storedState(run);
    return stepRuns(state, reason);
  }

  /** The state a run that stays as it is reads: what it waits on, or how it ended. */
  private async stayedState(key: string): Promise<string> {
    const run = await this.runs.findRun(key);
    return run ? storedState(run).state : 'waiting';
  }

  /** A person who asks for a Rebase while the host is down gets the plain reason; the automatic callers get the outage itself. */
  private async rebaseOrConflict(
    key: string,
    byParent: boolean,
    byMain: boolean,
    keepsWait: boolean,
    hostConflict: string | null,
  ): Promise<RebaseNext> {
    try {
      return await this.action.rebase(key, false, byParent, byMain, keepsWait, hostConflict);
    } catch (error) {
      if (isHostOutage(error) && !byMain) throw new ConflictException(error.message);
      throw error;
    }
  }
}
