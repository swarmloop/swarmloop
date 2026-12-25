import { Injectable } from '@nestjs/common';
import { REASON } from '../../../contract/reasons/reason-words';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../../contract/states/environment-build';
import { isEpic, settled } from '../../../contract/steps/subtask';
import { nextTryAt } from '../../../contract/states/waits';
import { Clock } from '../../../core/clock';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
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
   * read. `mains` is the tick's cache of repository mains. The backlog's flag is read right before its first wake, and
   * a backlog that is paused then wakes its runs no more.
   */
  async run(state: PassState, mains: Map<string, MainReading>): Promise<void> {
    const pass: Pass = { mains, builds: new Map(), state };
    for (const backlog of state.backlogs().filter((found) => !found.paused)) {
      const id = backlog.id as number;
      const records = state.tasksOf(id);
      const tasks = backlogTasks(records, new Set(), new Map());
      const runs = state.runsOf(id);
      let opened = false;
      for (const record of records) {
        const seen = record.runKey === null || settled(record) ? undefined : runs.runOf(record.runKey);
        if (!seen || seen.parentRunId !== null || !waitsForMain(seen)) continue;
        // An epic's own main move ends its wait, and `takesMain` reads the whole row of an epic only.
        let run = isEpic(seen) ? await this.runs.findRun(seen.key) : null;
        if (run && (await this.rebaser.takesMain(run))) continue;
        await readMainsToWake(this.host, record.repositories, backlog.owner, mains);
        const task = tasks.find((found) => found.id === record.slug) as BacklogTask;
        // A run that has nothing to be told or held costs no read: the wake reads what it acts on right before it acts.
        if (this.quiet(record, task, tasks, seen, pass)) continue;
        if (!opened && !(await this.backlogs.isOpen(id))) break;
        opened = true;
        state.changed(id);
        run ??= await this.runs.findRun(seen.key);
        if (run) await this.wake(backlog, record, task, tasks, run, pass);
      }
    }
  }

  /** Whether the wake of the run, as the pass read it, would write nothing: the words it shows are the stored ones, or its next try is not due. */
  private quiet(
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
    backlog: Backlog,
    record: BacklogTaskRecord,
    task: BacklogTask,
    tasks: BacklogTask[],
    run: RunEntity,
    { mains, builds }: Pass,
  ): Promise<void> {
    const words = taskWait(task, tasks, mains);
    if (words !== null) {
      const waiting = record.repositories.find((repository) => !mainPasses(mains.get(repository)));
      if (words !== storedState(run).reason?.message) {
        await this.hold.hold(run, waiting ?? record.repositories[0], mains);
      }
      return;
    }
    const named = record.repositories.map((repository) => `${repository}@${headOf(mains.get(repository))}`);
    if (named.length === 0) return;
    const move = { backlogId: backlog.id as number, task: record.slug, run, payload: {}, head: named.join(',') };
    // The environment build is read again here: the run may have entered the wait since the pass read its documents.
    const failure = brokenBuildOf(await this.documents.latestBody(run.key, ENVIRONMENT_BUILD));
    if (!failure) {
      const since = storedState(run).reason?.since ?? '';
      await this.rebases.send({ ...move, key: `main-wait-${run.key}-${since}-${named.join('-')}` });
      return;
    }
    if (!this.dueTry(run)) return;
    const built = this.tried(failure.repository, backlog.owner, builds);
    if (built) {
      // The key names the wait, which begins anew each time the run runs and fails again: a run woken by a build that
      // fails again on the same heads is woken again.
      const key = `main-wait-${run.key}-environment-${storedState(run).reason?.since ?? ''}-${named.join('-')}`;
      await this.rebases.send({ ...move, key });
      return;
    }
    await this.holdForEnvironment(
      run,
      failure,
      built === null ? null : nextTryAt(this.clock.now(), MAIN_BUILD_RETRY_MS),
    );
  }

  /** Holds the run on main's environment, naming the next try, or saying a try runs when none is set. */
  private async holdForEnvironment(
    run: RunEntity,
    { repository, file }: EnvironmentBuildFailure,
    retryAt: string | null,
  ): Promise<void> {
    const message =
      retryAt === null
        ? `waits for the environment of ${repository} to build: ${file} is being tried again on main`
        : `waits for the environment of ${repository} to build: ${file} does not build on main; next try at ${retryAt}`;
    if (message === storedState(run).reason?.message) return;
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
