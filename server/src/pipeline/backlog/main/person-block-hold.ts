import { Injectable } from '@nestjs/common';
import { blockedOnPerson, waitsOnLimit } from '../../../contract/states/waits';
import { isEpic, settled } from '../../../contract/steps/subtask';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { RunEntity } from '../../../history/entities';
import { storedState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { backlogTasks, dependencyWait, type BacklogTask } from '../scheduling/task-readiness';
import { BlockedParts } from './blocked-parts';
import { RedMainWait } from './red-main-wait';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/**
 * Holds a run that waits on a person to clear a block (not a question, a return, a stall or a limit) when its backlog
 * task depends on a task that is not settled, the way `StartGate` holds a run at the end of its step: the run goes on
 * the main wait with the words of that dependency, and its wait is then on the run. A run starts no step while it waits on a
 * person, so only this pass can hold it. An epic is not held while one of its parts waits on a limit. The parts of an
 * epic that were blocked are recorded for its wait, and its main move resumes them once the task is settled.
 */
@Injectable()
export class PersonBlockHold {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly hold: RedMainWait,
    private readonly blocked: BlockedParts,
  ) {}

  /**
   * One pass over the unsettled started tasks of the backlogs that are not paused. A backlog paused since the pass read
   * it is read again before each hold, and its runs are held no more.
   */
  async run(backlogs: Backlog[]): Promise<void> {
    for (const backlog of backlogs.filter((found) => !found.paused)) {
      const records = await this.backlogs.tasks(backlog.id as number);
      const tasks = backlogTasks(records, new Set(), new Map());
      for (const record of records) {
        if (record.runKey === null || settled(record)) continue;
        const shown = tasks.find((found) => found.id === record.slug) as BacklogTask;
        if (dependencyWait(shown, tasks) === null) continue;
        const run = await this.runs.findRun(record.runKey);
        const parts = run ? await this.partsOfHeld(run) : null;
        if (!run || parts === null) continue;
        if (!(await this.backlogs.isOpen(backlog.id as number))) break;
        await this.holdOnDependency(run, parts);
      }
    }
  }

  /** The parts of a run that waits on a person to clear a block and is not held back by a limit; null for a run to leave as it is. */
  private async partsOfHeld(run: RunEntity): Promise<RunEntity[] | null> {
    const { state, reason } = storedState(run);
    if (run.parentRunId !== null || !blockedOnPerson(state, reason) || waitsOnLimit(state, reason)) return null;
    const parts = isEpic(run) ? await this.runs.childRuns(run) : [];
    const onLimit = parts.some((part) => waitsOnLimit(storedState(part).state, storedState(part).reason));
    return onLimit ? null : parts;
  }

  private async holdOnDependency(run: RunEntity, parts: RunEntity[]): Promise<void> {
    if ((await this.hold.holdOnDependency(run.key)) === null || !isEpic(run)) return;
    const held = (await this.runs.findRun(run.key)) ?? run;
    await this.blocked.record(held, storedState(held).reason?.since ?? '', parts);
  }
}
