import { Injectable, Logger } from '@nestjs/common';
import { SKIPPED_NOTE } from '../../../contract/states/run-state';
import { BACKLOG_PLANNER_ACTOR } from '../../../contract/states/state-words';
import { isPlanned } from '../../../contract/states/planned';
import { waitsOnMerge } from '../../../contract/states/waits';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState } from '../../../history/run-state';
import { CommandService } from '../../commands/command.service';
import { skipRun } from '../../commands/skip-run';

/** Ends the run of a skipped backlog task as skipped, through the one path a skipped part takes. */
@Injectable()
export class TaskRunSkip {
  private readonly logger = new Logger(TaskRunSkip.name);

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly chat: PlanChatStore,
    private readonly commands: CommandService,
  ) {}

  /**
   * Skips the run with this key, stopping it as the given actor. A planned run is skipped as it is.
   * A missing run and one that has ended are left as they are.
   */
  async end(runKey: string, by?: string): Promise<void> {
    const run = await this.runs.findRun(runKey);
    if (!run) return;
    // A run that is done, or whose work is done and waits on its merge, has ended and is left as it is.
    const { state, reason } = storedState(run);
    if (state === 'done' || waitsOnMerge(state, reason)) return;
    // A planned run has no step, container or command to stop: skipping it only ends it.
    const planned = isPlanned(state, reason);
    await skipRun(
      { runs: this.runs, documents: this.documents, chat: this.chat },
      async (stopped) => {
        if (!planned) await this.commands.submit('stop', stopped.key, {}, { actor: by });
      },
      run,
      SKIPPED_NOTE,
    );
  }

  /**
   * Ends the run of every task a planner's turn saved skipped whose run has not ended, as the backlog planner's stop.
   * A failure is logged and the pass goes on.
   */
  async endSkipped(): Promise<void> {
    for (const backlog of await this.backlogs.listBacklogs()) {
      for (const task of await this.backlogs.tasks(backlog.id as number)) {
        if (task.status !== 'skipped') continue;
        try {
          await this.end(task.key, BACKLOG_PLANNER_ACTOR);
        } catch (error) {
          this.logger.warn(
            `ending ${task.key} of a skipped task failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  }
}
