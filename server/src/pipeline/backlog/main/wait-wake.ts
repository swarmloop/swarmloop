import { Injectable } from '@nestjs/common';
import { REASON } from '../../../contract/reasons/reason-words';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../../contract/states/environment-build';
import { isEpic, settled } from '../../../contract/steps/subtask';
import { nextTryAt } from '../../../contract/states/waits';
import { Clock } from '../../../core/clock';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { CommandEntity, RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState, type StoredRow } from '../../../history/run-state';
import { RunRebase } from '../../../steps/run-rebase';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { MAIN_BUILD_RETRY_MS, MainEnvironmentTry } from './environment-try';
import { MainRebaseSend } from './rebase-send';
import { brokenBuildOf, headOf, readMainsToWake, waitsForMain } from './readings';
import { RedMainWait } from './red-main-wait';
import { backlogTasks, mainPasses, taskWait, type BacklogTask, type MainReading } from '../scheduling/task-readiness';
import type { PassRun } from '../scheduling/tick/pass-runs';
import type { PassState } from '../scheduling/tick/pass-state';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/** A run that waits on the main wait, as the pass read it: its task, its backlog's tasks and the run's row in the pass state. */
interface Waiting {
  backlog: Backlog;
  record: BacklogTaskRecord;
  task: BacklogTask;
  tasks: BacklogTask[];
  seen: PassRun;
}

/** A run to wake, with its row, read right before the wakes. */
interface Woken extends Waiting {
  run: RunEntity;
}

/** What a wake acts on, read once for all the runs to wake: the run's environment build, its tries and its backlog's gate. */
interface WakeReads {
  build: string | null;
  tried: readonly CommandEntity[];
  gate: () => Promise<boolean>;
}

/** What one pass has read: the repository mains, and the result of the last try of each repository's main environment (null while it runs). */
interface Pass {
  mains: Map<string, MainReading>;
  builds: Map<string, boolean | null>;
  state: PassState;
}

/**
 * Ends the wait of a run that waits on the main wait and is not a part, nor an epic that the epic's main move takes (the
 * epic's main move ends theirs). The run keeps waiting while `taskWait` gives words for its task (a task it depends on
 * that is not settled, a fix task not settled, or a main that cannot be read; the task's own `fixesMain` repository is not
 * asked), and the words follow it. What main's CI reads, red or pending, holds nothing: once the fix of main merged the run goes on. Once it gives none the run is sent the plain `rebase` a person's Rebase sends, once per
 * wait and heads, even when it already holds those heads: the Rebase moves it onto main or finds it there, and resumes it.
 * The key names the wait, which begins anew each time the run is held again: a dependency that is skipped leaves the heads as
 * they were, and still wakes the run.
 *
 * A run that waits for the environment of its repository (it has an environment build document) is sent that Rebase
 * once main's environment builds: a fix task that merged and an outage that ended wake it the same way. While it does
 * not build the run is tried again on a timer. While a try runs, the run's words say that main's environment is being
 * tried again and name no next try; after a failed try, its words and `retryAt` name the next try. A try runs outside the
 * pass (`MainEnvironmentTry`): the pass starts it when it is due and reads its result in a later pass, never waiting for it.
 */
@Injectable()
export class MainWaitWake {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly runs: RunRepository,
    private readonly host: RepositoryHost,
    private readonly hold: RedMainWait,
    private readonly rebases: MainRebaseSend,
    private readonly clock: Clock,
    private readonly documents: DocumentRepository,
    private readonly environment: MainEnvironmentTry,
    private readonly rebaser: RunRebase,
  ) {}

  /**
   * One pass over the unsettled tasks of the backlogs that are not paused, from the tasks, runs and documents the pass
   * read. `mains` is the tick's cache of repository mains. What the wakes act on (the rows, the environment builds and
   * the last tries of all the runs to wake) is read once, right before the first wake. The backlog's flag is read right
   * before its first write, and a backlog that is paused then writes no more.
   */
  async run(state: PassState, mains: Map<string, MainReading>): Promise<void> {
    const pass: Pass = { mains, builds: new Map(), state };
    const woken = await this.toWake(this.waiting(state), pass);
    if (woken.length === 0) return;
    const keys = woken.map(({ run }) => run.key);
    const builds = await this.documents.latestBodyOfRuns(keys, ENVIRONMENT_BUILD);
    const tries = await this.rebases.lastTriesOf(woken.map(({ run }) => run.id));
    const gates = new Map<number, () => Promise<boolean>>();
    for (const wake of woken) {
      const id = wake.backlog.id as number;
      if (!gates.has(id)) gates.set(id, this.gateOf(state, id));
      const reads = { build: builds.get(wake.run.key) ?? null, tried: tries.get(wake.run.id) ?? [] };
      await this.wake(wake, pass, { ...reads, gate: gates.get(id) as () => Promise<boolean> });
    }
  }

  /** The runs of the backlogs that are not paused that wait on the main wait and are not parts, in the order of their tasks. */
  private waiting(state: PassState): Waiting[] {
    return state
      .backlogs()
      .filter((found) => !found.paused)
      .flatMap((backlog) => {
        const records = state.tasksOf(backlog.id as number);
        const tasks = backlogTasks(records, new Set(), new Map());
        const runs = state.runsOf(backlog.id as number);
        return records.flatMap((record) => {
          const seen = record.runKey === null || settled(record) ? undefined : runs.runOf(record.runKey);
          if (!seen || seen.parentRunId !== null || !waitsForMain(seen)) return [];
          const task = tasks.find((found) => found.id === record.slug) as BacklogTask;
          return [{ backlog, record, task, tasks, seen }];
        });
      });
  }

  /**
   * The runs to wake, with their rows, in order: those of `waiting` that are not left to an epic's own main move and that
   * have something to be told or held. The rows of the epics and of the runs not quiet are one read, right before the wakes.
   */
  private async toWake(waiting: Waiting[], pass: Pass): Promise<Woken[]> {
    const candidates: Waiting[] = [];
    for (const entry of waiting) {
      // An epic is read first: its own main move ends its wait, and only its row and documents say whether that takes it.
      if (isEpic(entry.seen) || !(await this.quiet(entry, pass))) candidates.push(entry);
    }
    if (candidates.length === 0) return [];
    const { rows, taken } = await this.rowsOf(candidates, pass.state);
    const woken: Woken[] = [];
    for (const entry of candidates) {
      const run = rows.get(entry.seen.key);
      const left = !isEpic(entry.seen) || (!taken.has(entry.seen.key) && !(await this.quiet(entry, pass)));
      if (run && left) woken.push({ ...entry, run });
    }
    return woken;
  }

  /**
   * The rows of the runs to look at, and the keys of the epics the main move takes. An epic that the epic main move of
   * this state read is not read again: its row and answer come from the state. The others are one read each.
   */
  private async rowsOf(candidates: Waiting[], state: PassState) {
    const rows = new Map<string, RunEntity>();
    const taken = new Set<string>();
    const unread: string[] = [];
    for (const { seen } of candidates) {
      const kept = state.keptEpic(seen.key);
      if (!kept) unread.push(seen.key);
      else {
        rows.set(seen.key, kept.row);
        if (kept.taken) taken.add(seen.key);
      }
    }
    const read = unread.length > 0 ? await this.runs.listByKeys(unread) : [];
    for (const row of read) rows.set(row.key, row);
    const epics = read.filter((row) => isEpic(row));
    for (const key of await this.rebaser.takesMainOf(epics)) taken.add(key);
    return { rows, taken };
  }

  /** Reads the mains the wake keys on, and says whether the wake would write nothing. */
  private async quiet({ backlog, record, task, tasks, seen }: Waiting, pass: Pass): Promise<boolean> {
    await readMainsToWake(this.host, record.repositories, backlog.owner, pass.mains);
    return this.wakesNothing(record, task, tasks, seen, pass);
  }

  /** The backlog's flag, read once and right before the first write there; false once the backlog is paused. */
  private gateOf(state: PassState, backlogId: number): () => Promise<boolean> {
    let open: boolean | undefined;
    return async () => {
      if (open === undefined) {
        open = await this.backlogs.isOpen(backlogId);
        if (open) state.changed(backlogId);
      }
      return open;
    };
  }

  /** Whether the wake of the run, as the pass read it, would write nothing: the words it shows are the stored ones, or its next try is not due. */
  private wakesNothing(
    record: BacklogTaskRecord,
    task: BacklogTask,
    tasks: BacklogTask[],
    seen: PassRun,
    { mains, state }: Pass,
  ): boolean {
    const words = taskWait(task, tasks, mains);
    if (words !== null) return words === storedState(seen).reason?.message;
    if (record.repositories.length === 0) return true;
    return brokenBuildOf(state.bodyOf(seen.key, ENVIRONMENT_BUILD)) !== null && !this.dueTry(seen);
  }

  private async wake(
    { backlog, record, task, tasks, run }: Woken,
    { mains, builds }: Pass,
    { build, tried, gate }: WakeReads,
  ): Promise<void> {
    const words = taskWait(task, tasks, mains);
    if (words !== null) {
      const waiting = record.repositories.find((repository) => !mainPasses(mains.get(repository)));
      if (words !== storedState(run).reason?.message && (await gate())) {
        await this.hold.hold(run, waiting ?? record.repositories[0], mains);
      }
      return;
    }
    const named = record.repositories.map((repository) => `${repository}@${headOf(mains.get(repository))}`);
    if (named.length === 0) return;
    const move = { backlogId: backlog.id as number, task: record.slug, run, payload: {}, head: named.join(',') };
    const failure = brokenBuildOf(build);
    if (!failure) {
      const since = storedState(run).reason?.since ?? '';
      await this.rebases.send({ ...move, key: `main-wait-${run.key}-${since}-${named.join('-')}` }, { tried, gate });
      return;
    }
    // A try starts a build or takes a finished result, so a backlog paused since the pass read it starts none.
    if (!this.dueTry(run) || !(await gate())) return;
    const built = this.tried(failure.repository, backlog.owner, builds);
    if (built) {
      // The key names the wait, which begins anew each time the run runs and fails again: a run woken by a build that
      // fails again on the same heads is woken again.
      const key = `main-wait-${run.key}-environment-${storedState(run).reason?.since ?? ''}-${named.join('-')}`;
      await this.rebases.send({ ...move, key }, { tried, gate });
      return;
    }
    const retryAt = built === null ? null : nextTryAt(this.clock.now(), MAIN_BUILD_RETRY_MS);
    await this.holdForEnvironment(run, failure, retryAt, gate);
  }

  /** Holds the run on main's environment, naming the next try, or saying a try runs when none is set. */
  private async holdForEnvironment(
    run: RunEntity,
    { repository, file }: EnvironmentBuildFailure,
    retryAt: string | null,
    gate: () => Promise<boolean>,
  ): Promise<void> {
    const message =
      retryAt === null
        ? `waits for the environment of ${repository} to build: ${file} is being tried again on main`
        : `waits for the environment of ${repository} to build: ${file} does not build on main; next try at ${retryAt}`;
    if (message === storedState(run).reason?.message || !(await gate())) return;
    await this.runs.release(run, {
      status: 'waiting',
      reason: { code: REASON.waitsForMain, message, ...(retryAt === null ? {} : { retryAt }) },
    });
  }

  /** False while the next try the run's wait names has not come. */
  private dueTry(run: StoredRow): boolean {
    const retryAt = storedState(run).reason?.retryAt;
    return !retryAt || Date.parse(retryAt) <= this.clock.now();
  }

  /** The runs of a repository in a pass share one read of its try. */
  private tried(repository: string, owner: string, builds: Map<string, boolean | null>): boolean | null {
    if (!builds.has(repository)) builds.set(repository, this.environment.attempt(repository, owner));
    return builds.get(repository) ?? null;
  }
}
