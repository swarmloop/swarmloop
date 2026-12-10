import { Injectable } from '@nestjs/common';
import type { BacklogSubtaskView, BacklogTaskView } from '../../contract/backlog/backlog';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { isEpic } from '../../contract/steps/subtask';
import type { LiveRun } from '../../eta/eta.types';
import { runEta } from '../../eta/run-eta';
import { runKind } from '../../eta/working-time';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import type { MilestoneRow, SummaryTask } from '../../history/backlog/summary-reads';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { storedState, type TaskStateRow } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import type { RunWaitEntity } from '../../history/waits/run-wait.entity';
import { RunWaitLog } from '../../history/waits/run-wait.log';
import { parseMergeRequests } from '../../steps/merge-request/record';
import { EtaSummary } from '../eta-summary';
import { milestoneEta, type MilestoneTask } from './milestone-cost';

const MERGE_REQUEST = 'merge_request';

/** The URLs of the merge requests a stored record lists. */
function mergeRequestUrls(body: string): string[] {
  return body ? parseMergeRequests(body).map((request) => request.url) : [];
}

/** What a task shows of its run besides the run's state: its place in the flow, its cost, its time and its subtasks. */
type TaskFigure = Pick<BacklogTaskView, 'step' | 'usd' | 'elapsedMs' | 'etaMs' | 'mergeRequests' | 'subtasks'>;

/** The figures of the started tasks of a backlog, and the time left of any set of its tasks. */
interface BacklogFigures {
  byRun: ReadonlyMap<string, TaskFigure>;
  /** The time left for the open tasks given, in milliseconds; null when none is open or one waits for a person. */
  milestoneEta: (tasks: readonly MilestoneTask[]) => number | null;
}

/** The live run of a task's run row, with its waits: what the time left of the run is worked out from. */
function liveRunOf(
  run: TaskStateRow & Pick<RunEntity, 'parentRunId' | 'epicAt' | 'stepStartedAt'>,
  waits: readonly Pick<RunWaitEntity, 'startedAt' | 'endedAt'>[],
): LiveRun {
  const { state, reason } = storedState(run);
  return {
    kind: runKind({ parentRunId: run.parentRunId?.toString(), epicAt: run.epicAt }),
    state,
    reason,
    currentStep: run.currentStep,
    stepStartedAt: run.stepStartedAt,
    waits: waits.map((wait) => ({ from: wait.startedAt, to: wait.endedAt })),
  };
}

/** The figures of each started task of a backlog, read from its run and the runs of its subtasks. */
@Injectable()
export class TaskFigures {
  constructor(
    private readonly runs: RunRepository,
    private readonly calls: AgentCallRepository,
    private readonly waitLog: RunWaitLog,
    private readonly documents: DocumentRepository,
    private readonly etas: EtaSummary,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  /** The figures of each run of `runs` by run key. A task whose run has not started has none, which reads as zeros. */
  async of(runs: ReadonlyMap<string, RunEntity>): Promise<BacklogFigures> {
    const started = [...runs.values()];
    // Only a split run has subtasks, so the others cost no read of them.
    const children = new Map(
      await Promise.all(
        started.map(async (run) => [run.key, isEpic(run) ? await this.runs.children(run) : []] as const),
      ),
    );
    const everyRun = [...started, ...[...children.values()].flat()];
    const [spend, waits, table, requests] = await Promise.all([
      this.calls.spendOfRuns(everyRun.map((run) => run.key)),
      this.waitLog.waitsOf(started.map((run) => run.id)),
      this.etas.table(),
      this.documents.latestDocuments(
        started.map((run) => run.id),
        [MERGE_REQUEST],
      ),
    ]);
    const urls = new Map(requests.map((document) => [document.runId, mergeRequestUrls(document.body)]));
    const now = this.clock.now();
    const at = new Date(now).toISOString();
    const usdOf = (run: RunEntity) => spend.get(run.key) ?? 0;
    const byRun = new Map<string, TaskFigure>();
    const lives = new Map<string, LiveRun>();
    for (const run of started) {
      const subtasks = (children.get(run.key) ?? []).map((child) => this.subtaskOf(child, usdOf(child), now));
      const live = liveRunOf(run, waits.get(run.id) ?? []);
      lives.set(run.key, live);
      byRun.set(run.key, {
        step: run.currentStep || null,
        usd: subtasks.reduce((sum, subtask) => sum + subtask.usd, usdOf(run)),
        elapsedMs: elapsedOf(run, now),
        etaMs: runEta(live, table, at)?.leftMs ?? null,
        mergeRequests: urls.get(run.id) ?? [],
        subtasks,
      });
    }
    return {
      byRun,
      milestoneEta: (tasks) => milestoneEta(tasks, lives, table, this.config.env.BACKLOG_PARALLEL, at),
    };
  }

  /** The time left of each milestone of `active`, by milestone id, worked out as a milestone's view works it out. */
  async timeLeftOf(
    active: readonly Pick<MilestoneRow, 'id'>[],
    tasks: readonly SummaryTask[],
  ): Promise<ReadonlyMap<number, number | null>> {
    const started = tasks.flatMap((task) => (task.run === null ? [] : [task.run]));
    const [waits, table] = await Promise.all([this.waitLog.waitsOf(started.map((run) => run.id)), this.etas.table()]);
    const lives = new Map<string, LiveRun>(started.map((run) => [run.key, liveRunOf(run, waits.get(run.id) ?? [])]));
    const now = this.clock.iso();
    return new Map(
      active.map((milestone) => {
        const own = tasks
          .filter((task) => task.milestoneId === milestone.id)
          .map(({ slug, status, depends, run }) => ({ slug, status, depends, runKey: run?.key ?? null }));
        return [milestone.id, milestoneEta(own, lives, table, this.config.env.BACKLOG_PARALLEL, now)] as const;
      }),
    );
  }

  private subtaskOf(child: RunEntity, usd: number, now: number): BacklogSubtaskView {
    return {
      title: child.title ?? child.taskId ?? child.key,
      state: storedState(child).state,
      step: child.currentStep || null,
      runKey: child.key,
      usd,
      elapsedMs: elapsedOf(child, now),
    };
  }
}

/** The figures of a task with no run yet. */
export function noFigures(): TaskFigure {
  return { step: null, usd: 0, elapsedMs: 0, etaMs: null, mergeRequests: [], subtasks: [] };
}

/** How long a run has been going, or took once it is done. */
function elapsedOf(run: RunEntity, now: number): number {
  const end = storedState(run).state === 'done' && run.doneAt ? Date.parse(run.doneAt) : now;
  return Math.max(0, end - Date.parse(run.createdAt));
}
