import { Injectable } from '@nestjs/common';
import { settled } from '../../../contract/steps/subtask';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { storedState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import type { RunEntity } from '../../../history/entities';
import { RunRebase } from '../../../steps/run-rebase';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { BlockedParts } from './blocked-parts';
import { MainHeld } from './held';
import { MainRebaseSend } from './rebase-send';
import { brokenBuild, headOf, readMainsToWake, waitsForMain } from './readings';
import {
  backlogTasks,
  dependencyWait,
  mainPasses,
  taskWait,
  type BacklogTask,
  type MainReading,
} from '../scheduling/task-readiness';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/** A repository whose main is green, or has no CI, at a head an epic does not hold yet. */
interface NewHead {
  repository: string;
  head: string;
}

/**
 * Brings a new green main, or a new main with no CI, into the running epics of the backlogs. An epic whose subtasks are idle is sent the same
 * `rebase` a person's Rebase sends; the key names the epic and the heads, so each head moves an epic once. An epic whose
 * task depends on a task that is not settled is not moved: it is held for that task and moves once it merges. An epic
 * that waits on the main wait, or one of whose parts does (not for main's environment, which is tried on a timer), and whose task waits for nothing now (a merged fix of main included, whatever main's CI
 * reads), is sent that `rebase` once per wait even when it already holds main's heads (a dependency that was skipped,
 * or one that merged in another repository), so it never stays waiting with words that no longer hold. Its move onto a
 * new head takes only green or no-CI heads. An epic that was held while its parts were blocked first has those parts
 * resumed as a person's Resume does, and is sent its rebase in a later pass, once its parts are idle again.
 */
@Injectable()
export class EpicMainMoves {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly rebaser: RunRebase,
    private readonly held: MainHeld,
    private readonly host: RepositoryHost,
    private readonly rebases: MainRebaseSend,
    private readonly documents: DocumentRepository,
    private readonly blocked: BlockedParts,
  ) {}

  /**
   * One pass over the unsettled tasks of the backlogs that are not paused. `mains` is the tick's cache of repository mains.
   * A backlog paused since the pass read it is read again before each move, and its epics move no more.
   */
  async run(backlogs: Backlog[], mains: Map<string, MainReading>): Promise<void> {
    for (const backlog of backlogs.filter((found) => !found.paused)) {
      const records = await this.backlogs.tasks(backlog.id as number);
      const tasks = backlogTasks(records, new Set(), new Map());
      for (const task of records) {
        if (task.runKey === null || settled(task)) continue;
        const shown = tasks.find((found) => found.id === task.slug) as BacklogTask;
        if (dependencyWait(shown, tasks) !== null) continue;
        const epic = await this.runs.findRun(task.runKey);
        if (!epic || !(await this.rebaser.takesMain(epic)) || !(await this.rebaser.subtasksIdle(epic))) continue;
        await readMainsToWake(this.host, task.repositories, backlog.owner, mains);
        const heads = await this.newHeads(epic, task, mains);
        const held = heads.length === 0 ? await this.heldOnMain(epic) : null;
        const wakes = held !== null && taskWait(shown, tasks, mains) === null;
        if (heads.length === 0 && !wakes) continue;
        if (!(await this.backlogs.isOpen(backlog.id as number))) break;
        if (await this.resumesParts(epic, shown, tasks, mains)) continue;
        if (wakes) await this.wake(backlog, task, epic, held, mains);
        else await this.move(backlog, task, epic, heads);
      }
    }
  }

  /**
   * An epic held on the main wait while its parts were blocked, whose task waits for nothing now, first has those parts
   * resumed, as a person's Resume does. True when it did: its rebase, or its move, follows in a later pass, once its parts are idle.
   */
  private async resumesParts(
    epic: RunEntity,
    shown: BacklogTask,
    tasks: BacklogTask[],
    mains: Map<string, MainReading>,
  ): Promise<boolean> {
    if (!waitsForMain(epic) || taskWait(shown, tasks, mains) !== null) return false;
    return this.blocked.resume(epic, storedState(epic).reason?.since ?? '');
  }

  private async newHeads(epic: RunEntity, task: BacklogTaskRecord, mains: Map<string, MainReading>) {
    const heads: NewHead[] = [];
    for (const repository of task.repositories) {
      const reading = mains.get(repository);
      const head = reading && 'head' in reading ? reading.head : null;
      if (!mainPasses(reading) || !head) continue;
      if (!(await this.held.holds(epic.key, repository, head))) heads.push({ repository, head });
    }
    return heads;
  }

  /**
   * The run that holds the epic on the main wait: the epic itself, or one of its parts; null when none does. A part that waits
   * for main's environment is not one: such a part (one with a stored broken build) waits for a new green head of main,
   * which this move's newHeads path gives it.
   */
  private async heldOnMain(epic: RunEntity): Promise<RunEntity | null> {
    if (waitsForMain(epic)) return epic;
    for (const part of (await this.runs.childRuns(epic)).filter(waitsForMain)) {
      if (!(await brokenBuild(this.documents, part))) return part;
    }
    return null;
  }

  /** Sends the epic held on the main wait its rebase once per wait: the key names the wait of the run that holds it, as the plain wake's does. */
  private async wake(
    backlog: Backlog,
    task: BacklogTaskRecord,
    epic: RunEntity,
    held: RunEntity | null,
    mains: Map<string, MainReading>,
  ) {
    const named = task.repositories.map((repository) => `${repository}@${headOf(mains.get(repository))}`);
    if (named.length === 0) return;
    const since = storedState(held ?? epic).reason?.since ?? '';
    await this.rebases.send({
      backlogId: backlog.id as number,
      task: task.slug,
      run: epic,
      key: `epic-main-${epic.key}-wait-${since}-${named.join('-')}`,
      payload: {},
      head: named.join(','),
    });
  }

  /** Sends the epic its main move once per head. */
  private async move(backlog: Backlog, task: BacklogTaskRecord, epic: RunEntity, heads: NewHead[]): Promise<void> {
    const named = heads.map(({ repository, head }) => `${repository}@${head}`);
    await this.rebases.send({
      backlogId: backlog.id as number,
      task: task.slug,
      run: epic,
      key: `epic-main-${epic.key}-${named.join('-')}`,
      payload: { main: heads.map(({ repository, head }) => `${repository} at ${head}`).join(', ') },
      head: named.join(','),
    });
  }
}
