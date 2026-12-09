import { Injectable } from '@nestjs/common';
import { REASON } from '../../../contract/reasons/reason-words';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../../contract/states/environment-build';
import { settled } from '../../../contract/steps/subtask';
import { nextTryAt } from '../../../contract/states/waits';
import { Clock } from '../../../core/clock';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { storedState } from '../../../history/run-state';
import { RunRebase } from '../../../steps/run-rebase';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import { MAIN_BUILD_RETRY_MS, MainEnvironmentTry } from './environment-try';
import { MainRebaseSend } from './rebase-send';
import { readMains } from './readings';
import { RedMainWait } from './red-main-wait';
import { backlogTasks, mainPasses, taskWait, type BacklogTask, type MainReading } from '../scheduling/task-readiness';

type Backlog = Awaited<ReturnType<BacklogRepository['listBacklogs']>>[number];

/** What one pass has read: the repository mains, and the result of the last try of each repository's main environment (null while it runs). */
interface Pass {
  mains: Map<string, MainReading>;
  builds: Map<string, boolean | null>;
}

/**
 * Ends the wait of a run that waits on the main wait and is not a part, nor an epic that the epic's main move takes (the
 * epic's main move ends theirs). The run keeps waiting while `taskWait` gives words for its task (a task it depends on
 * that is not settled, a fix task not settled, or a main that does not pass; the task's own `fixesMain` repository is not
 * asked), and the words follow it. Once it gives none the run is sent the plain `rebase` a person's Rebase sends, once per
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

  /** One pass over the unsettled tasks of the backlogs that are not paused. `mains` is the tick's cache of repository mains. */
  async run(backlogs: Backlog[], mains: Map<string, MainReading>): Promise<void> {
    const pass: Pass = { mains, builds: new Map() };
    for (const backlog of backlogs.filter((found) => !found.paused)) {
      const records = await this.backlogs.tasks(backlog.id as number);
      const tasks = backlogTasks(records, new Set(), new Map());
      for (const record of records) {
        const run = record.runKey === null || settled(record) ? null : await this.runs.findRun(record.runKey);
        if (!run || run.parentRunId !== null || !waitsForMain(run) || (await this.rebaser.takesMain(run))) continue;
        await readMains(this.host, record.repositories, backlog.owner, mains);
        const task = tasks.find((found) => found.id === record.slug) as BacklogTask;
        await this.wake(backlog, record, task, tasks, run, pass);
      }
    }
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
    const failure = await this.brokenBuild(run);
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

  /** The environment build the run waits on, or null for a run that waits for a green main. */
  private async brokenBuild(run: RunEntity): Promise<EnvironmentBuildFailure | null> {
    const body = await this.documents.latestBody(run.key, ENVIRONMENT_BUILD);
    return body ? (JSON.parse(body) as EnvironmentBuildFailure) : null;
  }

  /** False while the next try the run's wait names has not come. */
  private dueTry(run: RunEntity): boolean {
    const retryAt = storedState(run).reason?.retryAt;
    return !retryAt || Date.parse(retryAt) <= this.clock.now();
  }

  /** The runs of a repository in a pass share one read of its try. */
  private tried(repository: string, owner: string, builds: Map<string, boolean | null>): boolean | null {
    if (!builds.has(repository)) builds.set(repository, this.environment.attempt(repository, owner));
    return builds.get(repository) ?? null;
  }
}

function waitsForMain(run: RunEntity): boolean {
  const { state, reason } = storedState(run);
  return state === 'waiting' && reason?.code === REASON.waitsForMain;
}

/** The head a passing main names; a main with no CI may name none, and then its state names the event. */
function headOf(reading: MainReading | undefined): string {
  return (reading && 'head' in reading ? reading.head : null) || (reading?.state ?? '');
}
