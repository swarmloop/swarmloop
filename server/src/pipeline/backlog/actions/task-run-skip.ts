import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { SKIPPED_NOTE } from '../../../contract/states/run-state';
import { waitsOnMerge } from '../../../contract/states/waits';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { CommandRepository } from '../../../history/commands/command.repository';
import type { RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState, type StoredRow } from '../../../history/run-state';
import { ServerClosing } from '../../../core/errors/server-closing';
import { backgroundWork } from '../../../core/runtime/background-work';
import { PipelineService } from '../../pipeline.service';
import { skipRun, type SkipControls } from '../../commands/skip-run';
import { SubtaskPort } from '../../subtasks/port';
import type { PassState } from '../scheduling/tick/pass-state';

/** A run that is done, or whose work is done and waits on its merge, has ended and is left as it is. */
function ended(run: StoredRow): boolean {
  const { state, reason } = storedState(run);
  return state === 'done' || waitsOnMerge(state, reason);
}

/**
 * Ends the run of a skipped backlog task as skipped, through the one path a skipped part takes, and ends the parts of an
 * epic run the same way. A run whose step is running is skipped in the background, and so are the parts, because the HTTP
 * request and the backlog tick that call it never wait for a step.
 */
@Injectable()
export class TaskRunSkip implements OnModuleDestroy {
  private readonly logger = new Logger(TaskRunSkip.name);
  private readonly owner = backgroundWork.owner('TaskRunSkip');
  /** The background skip in flight for each run key: one per key, gone when it ends. */
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly controls: SkipControls = {
    interrupt: (key) => this.pipeline.interrupt(key, { command: 'skip' }),
    supersede: (runId) => this.commands.supersede(runId),
  };

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly chat: PlanChatStore,
    private readonly pipeline: PipelineService,
    private readonly commands: CommandRepository,
    private readonly subtasks: SubtaskPort,
  ) {}

  /** Waits for the background skips in flight. */
  onModuleDestroy(): Promise<void> {
    return this.owner.settled();
  }

  /**
   * Skips the run with this key. A missing run and one that has ended are left as they are. A run whose step is claimed or
   * running returns at once, and is skipped in the background.
   */
  async end(runKey: string): Promise<void> {
    const run = await this.runs.findRun(runKey);
    if (run && !ended(run)) await this.skip(run);
  }

  /**
   * Ends the run of every task a planner's turn saved skipped whose run has not ended, from the run rows the pass read.
   * A run already skipped in the background is passed over. A failure is logged and the pass goes on.
   */
  async endSkipped(state: PassState): Promise<void> {
    for (const backlog of state.backlogs()) {
      for (const row of state.skippedRows(backlog.id as number)) {
        if (ended(row) || this.inFlight.has(row.key)) continue;
        state.changed(backlog.id as number);
        try {
          await this.skip(row);
        } catch (error) {
          this.logger.warn(
            `ending ${row.key} of a skipped task failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  }

  /** A claimed or running run is skipped in the background, once per key; any other run is skipped before this returns. */
  private async skip(run: RunEntity): Promise<void> {
    if (this.inFlight.has(run.key)) return;
    if (this.pipeline.claimed(run.key) || run.status === 'running') {
      this.inFlight.set(
        run.key,
        this.owner.track(this.skipInBackground(run)).finally(() => this.inFlight.delete(run.key)),
      );
      return;
    }
    await this.skipOnce(run);
  }

  /** The background skip: a server close ends it quietly, and any other failure is logged. */
  private async skipInBackground(run: RunEntity): Promise<void> {
    try {
      await this.skipOnce(run);
    } catch (error) {
      if (error instanceof ServerClosing) return;
      this.logger.warn(
        `ending ${run.key} of a skipped task failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Skips the run once, then ends its parts. A Stop that overtook it is logged, and the next pass tries again. */
  private async skipOnce(run: RunEntity): Promise<void> {
    const outcome = await skipRun(
      { runs: this.runs, documents: this.documents, chat: this.chat },
      this.controls,
      run,
      SKIPPED_NOTE,
    );
    if (outcome === 'stopped') {
      this.logger.warn(`ending ${run.key} of a skipped task was overtaken by a Stop; the next pass tries again`);
      return;
    }
    void this.owner.track(this.endParts(outcome ?? run));
  }

  /**
   * Ends the parts of a skipped epic that are not done, each as a skipped part is ended: skipped, never stopped, with their
   * merge requests closed. A part may be running, so this waits in the background and never fails the skip; a server close
   * ends it quietly.
   */
  private async endParts(epic: RunEntity): Promise<void> {
    try {
      const parts = (await this.runs.childRuns(epic)).filter((part) => storedState(part).state !== 'done');
      for (const part of parts) await this.subtasks.closeSkipped(epic, part, SKIPPED_NOTE);
    } catch (error) {
      if (error instanceof ServerClosing) return;
      this.logger.warn(
        `ending the parts of ${epic.key} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
