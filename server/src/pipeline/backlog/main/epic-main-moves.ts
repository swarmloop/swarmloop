import { Injectable } from '@nestjs/common';
import { ENVIRONMENT_BUILD } from '../../../contract/states/environment-build';
import { isEpic, settled } from '../../../contract/steps/subtask';
import { noteChanged } from '../../../core/runtime/operation';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { storedState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import type { RunEntity } from '../../../history/entities';
import { RunRebase } from '../../../steps/run-rebase';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { BlockedParts } from './blocked-parts';
import { MainHeld } from './held';
import { MainRebaseSend } from './rebase-send';
import { brokenBuildOf, headOf, readMainsToWake, waitsForMain } from './readings';
import {
  backlogTasks,
  dependencyWait,
  mainPasses,
  taskWait,
  type BacklogTask,
  type MainReading,
} from '../scheduling/task-readiness';
import type { PassRun, PassRuns } from '../scheduling/tick/pass-runs';
import type { PassState } from '../scheduling/tick/pass-state';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/**
 * The run that holds the epic on the main wait: the epic itself, or one of its parts; null when none does. A part that waits
 * for main's environment is not one: such a part (one with a stored broken build) waits for a new green head of main,
 * which the move's newHeads path gives it.
 */
function heldOnMain(epic: PassRun, runs: PassRuns, state: PassState): PassRun | null {
  if (waitsForMain(epic)) return epic;
  const parts = runs.partsOf(epic).filter(waitsForMain);
  return parts.find((part) => !brokenBuildOf(state.bodyOf(part.key, ENVIRONMENT_BUILD))) ?? null;
}

/** A repository whose main is green, or has no CI, at a head an epic does not hold yet. */
interface NewHead {
  repository: string;
  head: string;
}

/**
 * Brings a green main, or a main with no CI, into the running epics of the backlogs when its head carries a merged fix
 * of main that the epic's worktree lacks: a task of the backlog with `fixesMain` for that repository. The epic is sent the same `rebase` a person's Rebase sends, whether its parts run or not; the key names
 * the epic and the heads, so each head moves an epic once. Any other new head is taken at the epic's merge. An epic whose
 * task depends on a task that is not settled is not moved: it is held for that task and moves once it merges. An epic
 * that waits on the main wait, or one of whose parts does (not for main's environment, which is tried on a timer), and whose task waits for nothing now (a merged fix of main included, whatever main's CI
 * reads), is sent that `rebase` once per wait even when it already holds main's heads (a dependency that was skipped,
 * or one that merged in another repository), so it never stays waiting with words that no longer hold. Its move onto a
 * new head takes only green or no-CI heads. An epic that was held while its parts were blocked first has those parts
 * resumed as a person's Resume does, and is sent its rebase in a later pass.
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
    private readonly blocked: BlockedParts,
  ) {}

  /**
   * One pass over the unsettled tasks of the backlogs that are not paused, from the tasks, runs, parts and documents
   * the pass read. `mains` is the tick's cache of repository mains. The backlog's flag is read right before its first
   * move, and a backlog that is paused then moves its epics no more.
   */
  async run(state: PassState, mains: Map<string, MainReading>): Promise<void> {
    const backlogs = state.backlogs().filter((found) => !found.paused);
    const open = new Map(
      backlogs.map((backlog) => [backlog.id as number, this.openEpics(state, backlog.id as number)]),
    );
    // Only an epic takes a main move, and its routing reads its whole row and documents: those of the open epics are one read each.
    const keys = [...open.values()].flat().map((task) => task.runKey as string);
    const rows = new Map((keys.length > 0 ? await this.runs.listByKeys(keys) : []).map((row) => [row.key, row]));
    const taking = await this.rebaser.takesMainOf([...rows.values()]);
    state.keepEpics([...rows.values()], taking);
    for (const backlog of backlogs) {
      const id = backlog.id as number;
      const tasks = backlogTasks(state.tasksOf(id), new Set(), new Map());
      const runs = state.runsOf(id);
      let opened = false;
      for (const task of open.get(id) ?? []) {
        const epic = rows.get(task.runKey as string);
        if (!epic || !taking.has(epic.key)) continue;
        const shown = tasks.find((found) => found.id === task.slug) as BacklogTask;
        await readMainsToWake(this.host, task.repositories, backlog.owner, mains);
        const heads = await this.newHeads(state, id, epic, task, mains);
        const held = heads.length === 0 ? heldOnMain(runs.runOf(epic.key) as PassRun, runs, state) : null;
        const wakes = held !== null && taskWait(shown, tasks, mains) === null;
        if (heads.length === 0 && !wakes) continue;
        if (!opened && !(await this.backlogs.isOpen(id))) break;
        opened = true;
        state.changed(id);
        if (await this.resumesParts(epic, shown, tasks, mains)) continue;
        if (wakes) await this.wake(backlog, task, epic, held, mains);
        else await this.move(backlog, task, epic, heads);
      }
    }
  }

  /** The unsettled tasks of a backlog whose run is an epic with no dependency to wait for, as the pass read them. */
  private openEpics(state: PassState, backlogId: number): BacklogTaskRecord[] {
    const tasks = backlogTasks(state.tasksOf(backlogId), new Set(), new Map());
    const runs = state.runsOf(backlogId);
    return state.tasksOf(backlogId).filter((task) => {
      if (task.runKey === null || settled(task)) return false;
      const shown = tasks.find((found) => found.id === task.slug) as BacklogTask;
      const seen = runs.runOf(task.runKey);
      return dependencyWait(shown, tasks) === null && seen !== undefined && isEpic(seen);
    });
  }

  /**
   * An epic held on the main wait while its parts were blocked, whose task waits for nothing now, first has those parts
   * resumed, as a person's Resume does. True when it did: its rebase, or its move, follows in a later pass.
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

  /** The heads the epic takes: a green head it does not hold, when it carries a merged fix of main the epic's worktree lacks. */
  private async newHeads(
    state: PassState,
    backlogId: number,
    epic: RunEntity,
    task: BacklogTaskRecord,
    mains: Map<string, MainReading>,
  ) {
    const heads: NewHead[] = [];
    for (const repository of task.repositories) {
      const reading = mains.get(repository);
      const head = reading && 'head' in reading ? reading.head : null;
      if (!mainPasses(reading) || !head) continue;
      if (await this.held.holds(epic.key, repository, head)) continue;
      if (await this.lacksFix(state, backlogId, repository, epic)) heads.push({ repository, head });
    }
    return heads;
  }

  /** True when a merged fix of main in `repository` is a commit the epic's worktree does not hold. */
  private async lacksFix(state: PassState, backlogId: number, repository: string, epic: RunEntity): Promise<boolean> {
    for (const fix of state.tasksOf(backlogId)) {
      const commit = fix.merged[repository];
      if (fix.fixesMain !== repository || fix.status !== 'merged' || !commit) continue;
      if (!(await this.held.holds(epic.key, repository, commit))) return true;
    }
    return false;
  }

  /** Sends the epic held on the main wait its rebase once per wait: the key names the wait of the run that holds it, as the plain wake's does. */
  private async wake(
    backlog: Backlog,
    task: BacklogTaskRecord,
    epic: RunEntity,
    held: PassRun | null,
    mains: Map<string, MainReading>,
  ) {
    const named = task.repositories.map((repository) => `${repository}@${headOf(mains.get(repository))}`);
    if (named.length === 0) return;
    const since = storedState(held ?? epic).reason?.since ?? '';
    const sent = await this.rebases.send({
      backlogId: backlog.id as number,
      task: task.slug,
      run: epic,
      key: `epic-main-${epic.key}-wait-${since}-${named.join('-')}`,
      payload: {},
      head: named.join(','),
    });
    // Only a command that went to the epic changes the repositories it moved onto.
    if (sent) task.repositories.forEach(noteChanged);
  }

  /** Sends the epic its main move once per head. */
  private async move(backlog: Backlog, task: BacklogTaskRecord, epic: RunEntity, heads: NewHead[]): Promise<void> {
    const named = heads.map(({ repository, head }) => `${repository}@${head}`);
    const sent = await this.rebases.send({
      backlogId: backlog.id as number,
      task: task.slug,
      run: epic,
      key: `epic-main-${epic.key}-${named.join('-')}`,
      payload: { main: heads.map(({ repository, head }) => `${repository} at ${head}`).join(', ') },
      head: named.join(','),
    });
    if (sent) heads.forEach(({ repository }) => noteChanged(repository));
  }
}
