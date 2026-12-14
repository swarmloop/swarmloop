import { Injectable } from '@nestjs/common';
import type { BacklogSubtaskView, BacklogTaskView } from '../../contract/backlog/backlog';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { isEpic } from '../../contract/steps/subtask';
import type { LiveRun } from '../../eta/eta.types';
import { runEta } from '../../eta/run-eta';
import { runKind } from '../../eta/working-time';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { statusOf } from '../../history/backlog/task-rows';
import type { MilestoneRow, SummaryTask } from '../../history/backlog/summary-reads';
import { DocumentRepository } from '../../history/documents/document.repository';
import { MERGE_REQUEST, mergeRequestUrls } from '../../history/documents/merge-request-blocks';
import type { RunEntity } from '../../history/entities';
import type { FinalFigures } from '../../history/figures/final-figures';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { storedState, type TaskStateRow } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { RunWaitLog } from '../../history/waits/run-wait.log';
import { EtaSummary } from '../eta-summary';
import { milestoneEta, type MilestoneTask } from './milestone-cost';

/** What a task shows of its run besides the run's state: its place in the flow, its cost, its time and its subtasks. */
type TaskFigure = Pick<
  BacklogTaskView,
  'step' | 'usd' | 'elapsedMs' | 'etaMs' | 'mergeRequests' | 'subtasks' | 'mergedAt' | 'subtaskCounts'
>;

/** The figures of the started tasks of a backlog, and the time left of any set of its tasks. */
interface BacklogFigures {
  byRun: ReadonlyMap<string, TaskFigure>;
  /** The time left for the open tasks given, in milliseconds; null when none is open or one waits for a person. */
  milestoneEta: (tasks: readonly MilestoneTask[]) => number | null;
}

/** The live run of a task's run row, with its waits: what the time left of the run is worked out from. */
function liveRunOf(
  run: TaskStateRow & Pick<RunEntity, 'parentRunId' | 'epicAt' | 'stepStartedAt'>,
  waits: LiveRun['waits'],
): LiveRun {
  const { state, reason } = storedState(run);
  return {
    kind: runKind({ parentRunId: run.parentRunId?.toString(), epicAt: run.epicAt }),
    state,
    reason,
    currentStep: run.currentStep,
    stepStartedAt: run.stepStartedAt,
    waits,
  };
}

/**
 * The figures of each started task of a backlog, read from its run and the runs of its subtasks. A run that is done
 * has its figures stored on its row, and they are taken from there; only a run that is not done is worked out live.
 */
@Injectable()
export class TaskFigures {
  constructor(
    private readonly runs: RunRepository,
    private readonly calls: AgentCallRepository,
    private readonly waitLog: RunWaitLog,
    private readonly documents: DocumentRepository,
    private readonly etas: EtaSummary,
    private readonly figures: FinalFiguresStore,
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
    const open = everyRun.filter((run) => run.status !== 'done');
    const openStarted = started.filter((run) => run.status !== 'done');
    const [stored, spend, waits, table, requests] = await Promise.all([
      this.figures.of(everyRun),
      this.calls.spendOfRuns(open.map((run) => run.key)),
      this.waitLog.waitsOf(openStarted.map((run) => run.id)),
      this.etas.table(),
      this.documents.latestDocuments(
        openStarted.map((run) => run.id),
        [MERGE_REQUEST],
      ),
    ]);
    const urls = new Map(requests.map((document) => [document.runId, mergeRequestUrls(document.body)]));
    const now = this.clock.now();
    const at = new Date(now).toISOString();
    const usdOf = (run: RunEntity) => stored.get(run.key)?.usd ?? spend.get(run.key) ?? 0;
    const byRun = new Map<string, TaskFigure>();
    const lives = new Map<string, LiveRun>();
    for (const run of started) {
      const kept = stored.get(run.key);
      const subtasks = (children.get(run.key) ?? []).map((child) =>
        this.subtaskOf(child, usdOf(child), elapsedOf(child, now, stored.get(child.key))),
      );
      const live = liveRunOf(
        run,
        kept?.waits ?? (waits.get(run.id) ?? []).map((wait) => ({ from: wait.startedAt, to: wait.endedAt })),
      );
      lives.set(run.key, live);
      byRun.set(run.key, {
        step: run.currentStep || null,
        usd: subtasks.reduce((sum, subtask) => sum + subtask.usd, usdOf(run)),
        elapsedMs: elapsedOf(run, now, kept),
        etaMs: runEta(live, table, at)?.leftMs ?? null,
        mergeRequests: kept?.mergeRequests ?? urls.get(run.id) ?? [],
        subtasks,
        mergedAt: mergedAtOf(run),
        subtaskCounts: subtaskCountsOf(children.get(run.key) ?? []),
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
    const lives = new Map<string, LiveRun>(
      started.map((run) => [
        run.key,
        liveRunOf(
          run,
          (waits.get(run.id) ?? []).map((wait) => ({ from: wait.startedAt, to: wait.endedAt })),
        ),
      ]),
    );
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

  private subtaskOf(child: RunEntity, usd: number, elapsedMs: number): BacklogSubtaskView {
    return {
      title: child.title ?? child.taskId ?? child.key,
      state: storedState(child).state,
      step: child.currentStep || null,
      runKey: child.key,
      usd,
      elapsedMs,
    };
  }
}

/** The figures of a task with no run yet. */
export function noFigures(): TaskFigure {
  return {
    step: null,
    usd: 0,
    elapsedMs: 0,
    etaMs: null,
    mergeRequests: [],
    subtasks: [],
    mergedAt: null,
    subtaskCounts: null,
  };
}

/** How long a run has been going, or took once it is done: the stored figure of a run that ended. */
function elapsedOf(run: RunEntity, now: number, stored: FinalFigures | undefined): number {
  if (stored && run.doneAt && storedState(run).state === 'done') return stored.elapsedMs;
  return Math.max(0, now - Date.parse(run.createdAt));
}

/** When a run merged: its done time, once it is done with a merged outcome; null otherwise. */
function mergedAtOf(run: RunEntity): string | null {
  return storedState(run).outcome === 'merged' ? run.doneAt : null;
}

/** An epic's subtasks by state with the Overview's rule: skipped left out, running or green is running, the rest waits. */
function subtaskCountsOf(children: readonly RunEntity[]): BacklogTaskView['subtaskCounts'] {
  if (children.length === 0) return null;
  const counted = children.map(statusOf).filter((status) => status !== 'skipped');
  const merged = counted.filter((status) => status === 'merged').length;
  const running = counted.filter((status) => status === 'running' || status === 'green').length;
  return { merged, running, waiting: counted.length - merged - running, total: counted.length };
}
