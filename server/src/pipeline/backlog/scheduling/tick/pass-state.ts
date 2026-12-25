import { ENVIRONMENT_BUILD } from '../../../../contract/states/environment-build';
import { SUBTASKS_KIND, settled } from '../../../../contract/steps/subtask';
import type { BacklogRepository } from '../../../../history/backlog/backlog.repository';
import type { PassScope } from '../../../../history/backlog/rows/task-reads';
import type { BacklogRecord, BacklogTaskRecord, MilestoneRecord } from '../../../../history/backlog/writers';
import type { RunEntity } from '../../../../history/entities';
import { MERGE_REQUEST } from '../../../../history/documents/merge-request-blocks';
import { ARTIFACTS } from '../../../../steps/contract/artifacts';
import { PassRuns, type PassRun } from './pass-runs';

/** The kinds of document the sub-passes of a pass look at, for the runs of the tasks the pass looks at and their parts. */
const BODY_KINDS = [MERGE_REQUEST, ARTIFACTS.pipelineRef.kind, ENVIRONMENT_BUILD, SUBTASKS_KIND];

/** One backlog as a pass reads it. */
interface BacklogView {
  backlog: BacklogRecord;
  tasks: BacklogTaskRecord[];
  /** The run row of each task, in the order of the tasks. */
  rows: RunEntity[];
  runs: PassRuns;
  milestones: MilestoneRecord[];
}

/** The latest body of each kind that a run holds, by run key. */
type Bodies = ReadonlyMap<string, ReadonlyMap<string, string>>;

/**
 * Whether the pass looks at the run of a task: a task that is not settled, and a merged one whose commits are not all
 * kept yet, which the merge pass adopts from the run's outcome.
 */
function looksAtRun(task: BacklogTaskRecord): boolean {
  if (task.runKey === null) return false;
  return !settled(task) || (task.status === 'merged' && !task.repositories.every((repo) => repo in task.merged));
}

/** Reads the backlogs in scope with their tasks, the runs of the unsettled tasks, their parts and the milestones: one statement for each kind of fact. */
async function readViews(backlogs: BacklogRepository, scope: PassScope): Promise<Map<number, BacklogView>> {
  const found = scope === 'all' ? await backlogs.listBacklogs() : await backlogs.backlogsOf(scope);
  const views = new Map<number, BacklogView>();
  if (found.length === 0) return views;
  const { tasks, rows } = await backlogs.passTasks(scope);
  const keys = tasks.flatMap((task) => (looksAtRun(task) ? [task.runKey as string] : []));
  const top = await backlogs.passRuns(keys, scope);
  const parts = await backlogs.passParts(top.map((run) => run.id));
  const milestones = await backlogs.milestonesIn(scope);
  for (const backlog of found) {
    const id = backlog.id as number;
    views.set(id, {
      backlog,
      tasks: tasks.filter((task) => task.backlogId === id),
      rows: rows.filter((row) => row.backlogId === id),
      runs: PassRuns.of(
        top.filter((run) => run.backlogId === id),
        parts,
      ),
      milestones: milestones.get(id) ?? [],
    });
  }
  return views;
}

/** The latest documents of the kinds the pass looks at, for every run the views read, in one statement. */
async function readBodies(backlogs: BacklogRepository, views: Iterable<BacklogView>): Promise<Bodies> {
  const ids = new Set<number>();
  for (const { tasks, runs } of views) {
    const collect = (run: PassRun): void => {
      ids.add(run.id);
      runs.partsOf(run).forEach(collect);
    };
    for (const task of tasks) {
      const run = looksAtRun(task) ? runs.runOf(task.runKey as string) : undefined;
      if (run) collect(run);
    }
  }
  const bodies = new Map<string, Map<string, string>>();
  for (const { key, kind, body } of await backlogs.passDocuments([...ids], BODY_KINDS)) {
    bodies.set(key, (bodies.get(key) ?? new Map<string, string>()).set(kind, body));
  }
  return bodies;
}

/**
 * What one backlog pass reads of its backlogs, once at its start: the backlogs, their tasks with the slugs they depend
 * on, the runs of the tasks the pass looks at and their parts, the milestones, and the latest documents the
 * sub-passes look at. Every sub-pass takes them from here. A task a sub-pass saves goes into the state, and a backlog
 * a sub-pass changed is read again, only that one, by `reread`.
 */
export class PassState {
  private readonly changedIds = new Set<number>();

  private constructor(
    private readonly views: Map<number, BacklogView>,
    private readonly bodies: Bodies,
  ) {}

  /** Reads the backlogs in scope; the documents are read with all backlogs only. */
  static async read(backlogs: BacklogRepository, scope: PassScope = 'all'): Promise<PassState> {
    const views = await readViews(backlogs, scope);
    const bodies = scope === 'all' ? await readBodies(backlogs, views.values()) : new Map();
    return new PassState(views, bodies);
  }

  /** The backlogs, paused or not, in id order. */
  backlogs(): BacklogRecord[] {
    return [...this.views.values()].map(({ backlog }) => backlog);
  }

  /** The tasks of a backlog in plan order, as stored when the state was read, a saved one in place of its old record. */
  tasksOf(backlogId: number): BacklogTaskRecord[] {
    return this.viewOf(backlogId)?.tasks ?? [];
  }

  /** The run rows of a backlog's skipped tasks, as stored when the state was read. */
  skippedRows(backlogId: number): RunEntity[] {
    return (this.viewOf(backlogId)?.rows ?? []).filter((row) => row.taskStatus === 'skipped');
  }

  /** The runs of a backlog's tasks that are not settled, with their parts. */
  runsOf(backlogId: number): PassRuns {
    return this.viewOf(backlogId)?.runs ?? PassRuns.of([], []);
  }

  /** The milestones of a backlog in number order. */
  milestonesOf(backlogId: number): MilestoneRecord[] {
    return this.viewOf(backlogId)?.milestones ?? [];
  }

  /** The latest body of a kind the pass reads, of a run or a part of one; null when the run holds none. */
  bodyOf(runKey: string, kind: string): string | null {
    return this.bodies.get(runKey)?.get(kind) ?? null;
  }

  /** Puts a record a sub-pass saved in place of the one read, so the sub-passes after it see it. */
  saved(record: BacklogTaskRecord): void {
    const view = this.viewOf(record.backlogId);
    if (view) view.tasks = view.tasks.map((task) => (task.id === record.id ? record : task));
  }

  /** Marks a backlog a sub-pass changed: `reread` reads it again. */
  changed(backlogId: number): void {
    this.changedIds.add(backlogId);
  }

  /**
   * The state with the backlogs a sub-pass changed read again, and the documents kept. It reads the changed backlogs
   * only, and nothing when none changed.
   */
  async reread(backlogs: BacklogRepository): Promise<PassState> {
    if (this.changedIds.size === 0) return this;
    const fresh = await readViews(
      backlogs,
      [...this.changedIds].sort((a, b) => a - b),
    );
    const views = new Map([...this.views].filter(([id]) => !this.changedIds.has(id)));
    for (const [id, view] of fresh) views.set(id, view);
    return new PassState(new Map([...views].sort(([a], [b]) => a - b)), this.bodies);
  }

  private viewOf(backlogId: number): BacklogView | undefined {
    return this.views.get(backlogId);
  }
}
