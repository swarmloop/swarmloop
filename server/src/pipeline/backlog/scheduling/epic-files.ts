import { HttpException, Injectable, Logger } from '@nestjs/common';
import { parseSubtasks, settled, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import type { BacklogRecord } from '../../../history/backlog/writers';
import { BacklogActionSupport } from '../actions/action-support';
import { holdOrRefuse } from '../actions/task-claim';
import { TaskMoves } from '../actions/task-moves';
import { isStarted } from './task-rules';
import type { PassState } from './tick/pass-state';
import { listsFile } from '../../../steps/shared/subtasks/file-overlap';

/** The name the decisions of the chain carry when no person made the change. */
const ACTOR = 'swarmloop';

/** Whether the task's files already cover the file, read with its repositories (see `listsFile`). */
const namesFile = (task: BacklogTaskRecord, file: string): boolean => listsFile(task.files, file, task.repositories);

/**
 * An epic's task in the backlog names the files of its brief and every file its parts name, so the file chain sees what
 * the epic changes. On each pass the task of a started run takes the files its parts name that it lacks, whether the run
 * just split or its plan changed its parts; its files only grow. When one did, the chain is made again.
 */
@Injectable()
export class EpicFiles {
  private readonly logger = new Logger(EpicFiles.name);

  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly support: BacklogActionSupport,
    private readonly moves: TaskMoves,
  ) {}

  async run(state: PassState): Promise<void> {
    for (const backlog of state.backlogs()) {
      let grown = false;
      for (const task of state.tasksOf(backlog.id as number)) {
        if (!isStarted(task) || settled(task)) continue;
        grown = (await this.grow(backlog, task, state)) || grown;
      }
      if (grown && (await this.attempt(backlog, null, () => this.rechain(backlog))))
        state.changed(backlog.id as number);
    }
  }

  /** Adds the files the parts of the task's run name and the task lacks, the parts as the pass read them; true when the task was saved with more. */
  private async grow(backlog: BacklogRecord, task: BacklogTaskRecord, state: PassState): Promise<boolean> {
    const parts = parseSubtasks(state.bodyOf(task.runKey as string, SUBTASKS_KIND));
    const missing = [...new Set(parts.flatMap((part) => part.files ?? []))].filter((file) => !namesFile(task, file));
    if (missing.length === 0) return false;
    return this.attempt(backlog, task.slug, async () => {
      const saved = await this.support.write(undefined, async (writers) => {
        // The task is read again in the write: a skip or a merge OK that landed since the pass read it is kept.
        const current = (await writers.tasks(task.backlogId)).find(({ id }) => id === task.id) ?? task;
        await holdOrRefuse(writers, [current]);
        const added = missing.filter((file) => !namesFile(current, file));
        return writers.saveTask({ ...current, files: [...current.files, ...added] });
      });
      state.saved(saved);
    });
  }

  private rechain(backlog: BacklogRecord): Promise<void> {
    return this.support.write(undefined, (writers) => this.moves.rechain(writers, backlog, ACTOR));
  }

  /** A refusal of a write (a task changed since it was read, a chain that would close a cycle) is told and left for the next change of the backlog or the next pass. */
  private async attempt(backlog: BacklogRecord, slug: string | null, work: () => Promise<void>): Promise<boolean> {
    try {
      await work();
      return true;
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      const subject = slug === null ? 'the file chain' : `the files of ${slug}`;
      this.logger.warn(`backlog ${backlog.name}: ${subject} was not updated: ${error.message}`);
      return false;
    }
  }
}
