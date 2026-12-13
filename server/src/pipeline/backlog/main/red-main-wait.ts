import { Injectable } from '@nestjs/common';
import { settled } from '../../../contract/steps/subtask';
import { REASON } from '../../../contract/reasons/reason-words';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { SUBTASK_ASKING_STEPS } from '../../../steps/implement/asking/question';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { readMains } from './readings';
import {
  backlogTasks,
  dependencyWait,
  fixerOf,
  mainPasses,
  taskWait,
  type BacklogTask,
  type MainReading,
} from '../scheduling/task-readiness';

/**
 * A run that waits the way a backlog task does: for the fix task of its repository's main when its red is that main's red, and for a
 * task its backlog task depends on, which a started task takes after it has started.
 */
@Injectable()
export class RedMainWait {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly host: RepositoryHost,
  ) {}

  /**
   * The first repository of the run's backlog task (its epic's task for a part) that an unsettled task fixes and whose main
   * does not pass (it reads green, or has no CI), or null when the run is not at an implementation step (the only step a red reaches the planner
   * from), has no such task or none of its repositories is held back.
   */
  async repositoryFor(run: RunEntity): Promise<string | null> {
    if (!SUBTASK_ASKING_STEPS.includes(run.currentStep)) return null;
    const found = await this.taskOf(run);
    if (!found) return null;
    const { task, tasks, owner } = found;
    const held = task.repositories.filter((repository) => fixerOf(repository, task, tasks) !== undefined);
    if (held.length === 0) return null;
    const mains = new Map<string, MainReading>();
    await readMains(this.host, held, owner, mains);
    return held.find((repository) => !mainPasses(mains.get(repository))) ?? null;
  }

  /**
   * Releases the run to waiting with the words a backlog task shows for its main. `mains` is a cache of repository
   * mains (the scheduler pass's); the ones it lacks are read.
   */
  async hold(run: RunEntity, repository: string, mains: Map<string, MainReading> = new Map()): Promise<void> {
    const found = await this.taskOf(run);
    if (found) await readMains(this.host, found.task.repositories, found.owner, mains);
    const message = (found && taskWait(found.task, found.tasks, mains)) ?? `waits for a green main of ${repository}`;
    await this.release(run, message);
  }

  /**
   * Releases the task's own run to waiting when its backlog task depends on a task that is not settled, and returns the
   * words it shows; null, and nothing written, for a part, a run outside a backlog and a task with no unmet dependency.
   */
  async holdOnDependency(key: string): Promise<string | null> {
    const run = await this.runs.findRun(key);
    if (!run || run.parentRunId !== null) return null;
    const found = await this.taskOf(run);
    if (!found || settled(found.task)) return null;
    const message = dependencyWait(found.task, found.tasks);
    if (message === null) return null;
    await this.release(run, message);
    return message;
  }

  private async release(run: RunEntity, message: string): Promise<void> {
    await this.runs.release(run, { status: 'waiting', reason: { code: REASON.waitsForMain, message } });
  }

  private async taskOf(run: RunEntity) {
    const parent = run.parentRunId === null ? null : await this.runs.findById(run.parentRunId);
    const record = await this.backlogs.findTaskByRunKey((parent ?? run).key);
    if (!record) return null;
    const backlog = (await this.backlogs.listBacklogs()).find((found) => found.id === record.backlogId);
    if (!backlog) return null;
    const tasks = backlogTasks(await this.backlogs.tasks(record.backlogId), new Set(), new Map());
    const task = tasks.find((found) => found.runKey === record.runKey) as BacklogTask;
    return { task, tasks, owner: backlog.owner };
  }
}
