import { ENVIRONMENT_BUILD } from '../../../../contract/states/environment-build';
import { SUBTASKS_KIND, settled } from '../../../../contract/steps/subtask';
import type { BacklogRepository } from '../../../../history/backlog/backlog.repository';
import type { DocumentRepository } from '../../../../history/documents/document.repository';
import type { PassScope } from '../../../../history/backlog/rows/task-reads';
import type { BacklogRecord, BacklogTaskRecord, MilestoneRecord } from '../../../../history/backlog/writers';
import type { RunEntity } from '../../../../history/entities';
import { MERGE_REQUEST } from '../../../../history/documents/merge-request-blocks';
import { ARTIFACTS } from '../../../../steps/contract/artifacts';
import { PassRuns, type PassRun } from './pass-runs';

/** What a pass reads: the backlogs, with their runs, and the documents. */
export interface PassRepositories {
  backlogs: BacklogRepository;
  documents: DocumentRepository;
}

/** The kinds of document the sub-passes of a pass look at, for the runs of the tasks the pass looks at and their parts. */
/** The documents a run's open questions are read from; a run with none of them, outside research and plan, holds none. */
const QUESTION_KINDS = ['questions', 'subtask_questions', 'review_questions', 'pending'];

const BODY_KINDS = [
  ...QUESTION_KINDS,
  MERGE_REQUEST,
  ARTIFACTS.pipelineRef.kind,
  ARTIFACTS.delivery.kind,
  ENVIRONMENT_BUILD,
  SUBTASKS_KIND,
];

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

/**
 * Reads the backlogs in scope with their milestones, tasks, the runs of the unsettled tasks and their parts: one statement
 * for each kind of fact. A backlog the owner marked as deleted gets no view; it is given back in `deleting`.
 */
async function readViews(
  backlogs: BacklogRepository,
  scope: PassScope,
): Promise<{ views: Map<number, BacklogView>; deleting: BacklogRecord[] }> {
  const stored =
    scope === 'all'
      ? await backlogs.storedBacklogs()
      : (await backlogs.backlogsOf(scope)).map((record) => ({ record, deleting: false }));
  const deleting = stored.filter((row) => row.deleting).map((row) => row.record);
  const found = stored.filter((row) => !row.deleting).map((row) => row.record);
  const views = new Map<number, BacklogView>();
  if (found.length === 0) return { views, deleting };
  const milestones = await backlogs.milestonesIn(scope);
  const openMilestones = [...milestones.values()].flatMap((list) =>
    list.filter((milestone) => milestone.status !== 'accepted').map((milestone) => milestone.id as number),
  );
  const { tasks, rows } = await backlogs.passTasks(scope, openMilestones);
  const keys = tasks.flatMap((task) => (looksAtRun(task) ? [task.runKey as string] : []));
  const read = await backlogs.passRuns(keys, scope);
  const wanted = new Set(keys);
  const top = read.filter((run) => wanted.has(run.key));
  const parts = read.filter((run) => !wanted.has(run.key));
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
  return { views, deleting };
}

/** The latest documents of the kinds the pass looks at, for every run the views read, in one statement. */
async function readBodies(documents: DocumentRepository, views: Iterable<BacklogView>): Promise<Bodies> {
  const keys = new Map<number, string>();
  for (const { tasks, runs } of views) {
    const collect = (run: PassRun): void => {
      keys.set(run.id, run.key);
      runs.partsOf(run).forEach(collect);
    };
    for (const task of tasks) {
      const run = looksAtRun(task) ? runs.runOf(task.runKey as string) : undefined;
      if (run) collect(run);
    }
  }
  const bodies = new Map<string, Map<string, string>>();
  for (const { runId, kind, body } of await documents.latestDocuments([...keys.keys()], BODY_KINDS)) {
    const key = keys.get(runId) as string;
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
  /** The rows of the epics the epic main move looked at, each with whether the move takes it, for the main wake of the same state. */
  private readonly epicMoves = new Map<string, { row: RunEntity; taken: boolean }>();

  private constructor(
    private readonly views: Map<number, BacklogView>,
    private readonly bodies: Bodies,
    private readonly marked: BacklogRecord[],
  ) {}

  /** Reads the backlogs in scope; the documents are read with all backlogs only. */
  static async read(repositories: PassRepositories, scope: PassScope = 'all'): Promise<PassState> {
    const { views, deleting } = await readViews(repositories.backlogs, scope);
    const bodies = scope === 'all' ? await readBodies(repositories.documents, views.values()) : new Map();
    return new PassState(views, bodies, deleting);
  }

  /** The backlogs, paused or not, in id order; a backlog being deleted is in none of them. */
  backlogs(): BacklogRecord[] {
    return [...this.views.values()].map(({ backlog }) => backlog);
  }

  /** The backlogs the owner marked as deleted, whose removal the pass resumes. */
  deleting(): BacklogRecord[] {
    return this.marked;
  }

  /** The tasks of a backlog in plan order, as stored when the state was read, a saved one in place of its old record. */
  tasksOf(backlogId: number): BacklogTaskRecord[] {
    return this.viewOf(backlogId)?.tasks ?? [];
  }

  /** The run rows of a backlog's tasks, as stored when the state was read. */
  rowsOf(backlogId: number): RunEntity[] {
    return this.viewOf(backlogId)?.rows ?? [];
  }

  /** The run rows of a backlog's skipped tasks, as stored when the state was read. */
  skippedRows(backlogId: number): RunEntity[] {
    return this.rowsOf(backlogId).filter((row) => row.taskStatus === 'skipped');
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

  /**
   * Whether a run may hold an open question: it is at a step whose questions come from its results, or a document of
   * the kinds that hold questions exists. A run that cannot is spared the read of its documents.
   */
  mayHold(run: Pick<PassRun, 'key' | 'currentStep'>): boolean {
    if (run.currentStep === 'research' || run.currentStep === 'plan') return true;
    return QUESTION_KINDS.some((kind) => this.bodyOf(run.key, kind) !== null);
  }

  /** Keeps what the epic main move read of its epics, so the main wake of this state asks for none of them again. */
  keepEpics(rows: readonly RunEntity[], taken: ReadonlySet<string>): void {
    for (const row of rows) this.epicMoves.set(row.key, { row, taken: taken.has(row.key) });
  }

  /** The row of an epic the epic main move read in this state, and whether it takes it; undefined when it read none. */
  keptEpic(key: string): { row: RunEntity; taken: boolean } | undefined {
    return this.epicMoves.get(key);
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
  async reread(repositories: PassRepositories): Promise<PassState> {
    if (this.changedIds.size === 0) return this;
    const { views: fresh } = await readViews(
      repositories.backlogs,
      [...this.changedIds].sort((a, b) => a - b),
    );
    const views = new Map([...this.views].filter(([id]) => !this.changedIds.has(id)));
    for (const [id, view] of fresh) views.set(id, view);
    return new PassState(new Map([...views].sort(([a], [b]) => a - b)), this.bodies, this.marked);
  }

  private viewOf(backlogId: number): BacklogView | undefined {
    return this.views.get(backlogId);
  }
}
