import { Injectable } from '@nestjs/common';
import type { BacklogSubtaskView, BacklogTaskView } from '../../contract/backlog/backlog';
import type { RunEta } from '../../contract/views/eta';
import type { EtaTable } from '../../eta/eta.types';
import { Clock } from '../../core/clock';
import { countStatuses } from '../../contract/steps/status-counts';
import { isEpic } from '../../contract/steps/subtask';
import type { MilestoneRow, SummaryTask } from '../../history/backlog/summary-reads';
import { DocumentRepository } from '../../history/documents/document.repository';
import { MERGE_REQUEST, mergeRequestUrls } from '../../history/documents/merge-request-blocks';
import type { RunEntity } from '../../history/entities';
import type { FinalFigures } from '../../history/figures/final-figures';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { storedEta } from '../../history/kept-figures/run-eta.store';
import { storedState } from '../../history/run-state';
import type { SubtaskLine } from '../../history/runs/subtasks/line';
import { statusOf } from '../../history/backlog/task-rows';
import { RunRepository } from '../../history/runs/run.repository';
import { epicUsd } from '../../steps/shared/epics/epic-total';
import { EtaSummary } from '../eta-summary';
import { PlaceKeeper } from '../places/place-keeper';
import { milestoneEta, type MilestoneTask } from './milestone-cost';

/** What a task shows of its run besides the run's state: its place in the flow, its cost, its time and its subtasks. */
type TaskFigure = Pick<
  BacklogTaskView,
  'step' | 'usd' | 'elapsedMs' | 'etaMs' | 'mergeRequests' | 'mergedAt' | 'subtaskCounts'
>;

/** The figures of the started tasks of a backlog, and the time left of any set of its tasks. */
interface BacklogFigures {
  byRun: ReadonlyMap<string, TaskFigure>;
  /** The estimate for the open tasks given; null when none is open. It has no time when one waits for a person or it takes longer than usual. */
  milestoneEta: (tasks: readonly MilestoneTask[]) => RunEta | null;
}

/** The stored estimate of each run that has one, by run key, counted down to `now`. */
function etasOf(runs: readonly Pick<RunEntity, 'key' | 'eta'>[], now: number): Map<string, RunEta> {
  const etas = new Map<string, RunEta>();
  for (const run of runs) {
    const eta = storedEta(run.eta, now);
    if (eta) etas.set(run.key, eta);
  }
  return etas;
}

/**
 * The figures of each started task of a backlog, read from its run and the runs of its subtasks. A run that is done
 * has its figures stored on its row, and they are taken from there; only a run that is not done is worked out live.
 */
@Injectable()
export class TaskFigures {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly etas: EtaSummary,
    private readonly figures: FinalFiguresStore,
    private readonly places: PlaceKeeper,
    private readonly clock: Clock,
  ) {}

  /**
   * The figures of each run of `runs` by run key. A task whose run has not started has none, which reads as zeros.
   * `known` holds merge requests already read by run key: an open run in it reads no merge-request document.
   */
  async of(runs: ReadonlyMap<string, RunEntity>, known?: ReadonlyMap<string, string[]>): Promise<BacklogFigures> {
    const started = [...runs.values()];
    // Only a split run has subtasks, so the others cost no read of them.
    const lines = await this.runs.children(started.filter(isEpic).map((run) => run.id));
    const openStarted = started.filter((run) => run.status !== 'done');
    const unread = openStarted.filter((run) => !known?.has(run.key));
    const [stored, table, requests] = await Promise.all([
      this.figures.of(started),
      this.etas.table(),
      this.documents.latestDocuments(
        unread.map((run) => run.id),
        [MERGE_REQUEST],
      ),
    ]);
    const urls = new Map(requests.map((document) => [document.runId, mergeRequestUrls(document.body)]));
    const now = this.clock.now();
    const at = new Date(now).toISOString();
    const byRun = new Map<string, TaskFigure>();
    const estimates = etasOf(started, now);
    for (const run of started) {
      const kept = stored.get(run.key);
      const children = lines.get(run.id) ?? [];
      byRun.set(run.key, {
        step: run.currentStep || null,
        usd: epicUsd(run),
        elapsedMs: elapsedOf(run, now, kept),
        etaMs: estimates.get(run.key)?.leftMs ?? null,
        mergeRequests: kept?.mergeRequests ?? known?.get(run.key) ?? urls.get(run.id) ?? [],
        mergedAt: mergedAtOf(run),
        subtaskCounts: subtaskCountsOf(children),
      });
    }
    return {
      byRun,
      milestoneEta: (tasks) => this.milestoneTimeLeft(tasks, runs, estimates, table, at),
    };
  }

  /** The estimate of each milestone of `active`, by milestone id, worked out as a milestone's view works it out. */
  async timeLeftOf(
    active: readonly Pick<MilestoneRow, 'id'>[],
    tasks: readonly SummaryTask[],
  ): Promise<ReadonlyMap<number, RunEta | null>> {
    const table = await this.etas.table();
    const estimates = etasOf(
      tasks.flatMap((task) => (task.run === null ? [] : [task.run])),
      this.clock.now(),
    );
    const now = this.clock.iso();
    return new Map(
      active.map((milestone) => {
        const own = tasks.filter((task) => task.milestoneId === milestone.id);
        const runsOf = new Map(own.flatMap((task) => (task.run ? [[task.run.key, task.run] as const] : [])));
        const milestoneTasks = own.map(({ slug, status, depends, run }) => ({
          slug,
          status,
          depends,
          runKey: run?.key ?? null,
        }));
        return [milestone.id, this.milestoneTimeLeft(milestoneTasks, runsOf, estimates, table, now)] as const;
      }),
    );
  }

  /**
   * A milestone's time left over its tasks, with the places its own runs leave usable: the one figure both the backlog
   * view and the Overview show. `runs` holds the runs of the tasks by run key.
   */
  private milestoneTimeLeft(
    tasks: readonly MilestoneTask[],
    runs: ReadonlyMap<string, Pick<RunEntity, 'id'>>,
    estimates: ReadonlyMap<string, RunEta>,
    table: EtaTable,
    now: string,
  ): RunEta | null {
    return milestoneEta(tasks, estimates, table, this.places.usable(idsOf(tasks, runs)), now);
  }

  /** The subtask lines of one epic, as the board lists them under the task. */
  async linesOf(epic: Pick<RunEntity, 'id'>): Promise<BacklogSubtaskView[]> {
    const now = this.clock.now();
    return (await this.runs.childLines(epic)).map((child) => this.subtaskOf(child, elapsedOfLine(child, now)));
  }

  private subtaskOf(child: SubtaskLine, elapsedMs: number): BacklogSubtaskView {
    return {
      title: child.title ?? child.taskId ?? child.key,
      state: storedState(child).state,
      status: statusOf(child),
      step: child.currentStep || null,
      runKey: child.key,
      usd: child.spentUsd,
      elapsedMs,
    };
  }
}

/** The ids of the runs of the given tasks, found by their run keys in `runs`: the places a milestone's own work holds. */
function idsOf(tasks: readonly MilestoneTask[], runs: ReadonlyMap<string, Pick<RunEntity, 'id'>>): Set<number> {
  const ids = new Set<number>();
  for (const { runKey } of tasks) {
    const run = runKey === null ? undefined : runs.get(runKey);
    if (run) ids.add(run.id);
  }
  return ids;
}

/** The figures of a task with no run yet. */
export function noFigures(): TaskFigure {
  return { step: null, usd: 0, elapsedMs: 0, etaMs: null, mergeRequests: [], mergedAt: null, subtaskCounts: null };
}

/** How long a subtask has been going, or took once it is done: the way a done run's figures count it. */
function elapsedOfLine(line: SubtaskLine, now: number): number {
  const created = Date.parse(line.createdAt);
  if (line.doneAt && storedState(line).state === 'done') return Math.max(0, Date.parse(line.doneAt) - created);
  return Math.max(0, now - created);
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

/** An epic's subtasks by state with the Overview's rule; null for a task that has not split. */
function subtaskCountsOf(children: readonly SubtaskLine[]): BacklogTaskView['subtaskCounts'] {
  return children.length === 0 ? null : countStatuses(children.map(statusOf));
}
