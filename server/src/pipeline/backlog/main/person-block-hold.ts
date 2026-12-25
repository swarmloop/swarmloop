import { Injectable } from '@nestjs/common';
import { blockedOnPerson, waitsOnLimit } from '../../../contract/states/waits';
import { isEpic, settled } from '../../../contract/steps/subtask';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { storedState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { backlogTasks, dependencyWait, type BacklogTask } from '../scheduling/task-readiness';
import type { PassRun, PassRuns } from '../scheduling/tick/pass-runs';
import type { PassState } from '../scheduling/tick/pass-state';
import { BlockedParts } from './blocked-parts';
import { RedMainWait } from './red-main-wait';

/** The parts of a run that waits on a person to clear a block and is not held back by a limit; null for a run to leave as it is. */
function partsOfHeld(run: PassRun, runs: PassRuns): PassRun[] | null {
  const { state, reason } = storedState(run);
  if (run.parentRunId !== null || !blockedOnPerson(state, reason) || waitsOnLimit(state, reason)) return null;
  const parts = isEpic(run) ? runs.partsOf(run) : [];
  const onLimit = parts.some((part) => waitsOnLimit(storedState(part).state, storedState(part).reason));
  return onLimit ? null : parts;
}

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
   * One pass over the unsettled started tasks of the backlogs that are not paused, from the tasks, runs and parts the
   * pass read. The backlog's flag is read right before its first hold, and a backlog that is paused then holds no more.
   */
  async run(state: PassState): Promise<void> {
    for (const backlog of state.backlogs().filter((found) => !found.paused)) {
      const id = backlog.id as number;
      const records = state.tasksOf(id);
      const tasks = backlogTasks(records, new Set(), new Map());
      const runs = state.runsOf(id);
      let opened = false;
      for (const record of records) {
        if (record.runKey === null || settled(record)) continue;
        const shown = tasks.find((found) => found.id === record.slug) as BacklogTask;
        if (dependencyWait(shown, tasks) === null) continue;
        const run = runs.runOf(record.runKey);
        const parts = run ? partsOfHeld(run, runs) : null;
        if (!run || parts === null) continue;
        if (!opened && !(await this.backlogs.isOpen(id))) break;
        opened = true;
        if (await this.holdOnDependency(run, parts)) state.changed(id);
      }
    }
  }

  /** Holds the run on its dependency; true when it was held, and then its epic's blocked parts are recorded. */
  private async holdOnDependency(run: PassRun, parts: PassRun[]): Promise<boolean> {
    if ((await this.hold.holdOnDependency(run.key)) === null) return false;
    const held = isEpic(run) ? await this.runs.findRun(run.key) : null;
    if (held) await this.blocked.record(held, storedState(held).reason?.since ?? '', parts);
    return true;
  }
}
