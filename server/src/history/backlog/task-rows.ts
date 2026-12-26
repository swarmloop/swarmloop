import { renderProjects, storedProjects } from '../../config/agents/checkout-path';
import type { TaskMadeBy } from '../../contract/backlog/backlog';
import type { AttachmentRef } from '../../contract/documents/attachments';
import { REASON, type StateReason } from '../../contract/reasons/reason-words';
import { isPlanned } from '../../contract/states/planned';
import type { RunState } from '../../contract/states/run-state';
import { runTaskStatus, settled, type SubtaskStatus } from '../../contract/steps/subtask';
import type { RunEntity } from '../entities';
import { storedState, taskRunStateOf, waitColumns, writeRunState, type TaskStateRow } from '../run-state';

/** A backlog task as the code above `history/` reads it: the fields of its run, with its dependencies as slugs. */
export interface BacklogTaskRecord {
  id?: number;
  /** The key of the task's run, set when the task is added and never changed. */
  key: string;
  backlogId: number;
  milestoneId: number | null;
  slug: string;
  title: string;
  description: string;
  repositories: string[];
  covers: string[];
  depends: string[];
  /** The slugs among `depends` that the file chain made; absent means none. */
  chained?: string[];
  files: string[];
  proof: string[];
  manual: boolean;
  fixesMain: string | null;
  tunesChecks: string | null;
  status: SubtaskStatus;
  /** The key of the started run; null while the run is planned. */
  runKey: string | null;
  /** The stored state of the started run; null while the task has not started. Read from the run row, never written. */
  runState: RunState | null;
  /** The files a person or the planner put on the task; they move into the run when it starts. */
  attachments: AttachmentRef[];
  /** The owner key that holds the task's files until its run starts; null once the start moved them. */
  attachmentsOwner: string | null;
  /** What the scheduler says about the task, in words. */
  note: string;
  /** The owner asked to run the task now: it joins the scheduler whatever its milestone. */
  runNow: boolean;
  /** The owner said this task may merge, for a `manual` task or a backlog in mode `ok`. */
  mergeOk: boolean;
  merged: Record<string, string>;
  madeBy: TaskMadeBy;
  position: number;
  createdAt: string;
  /** How many changes by a person or the planner the task has had; set by the store, never by the caller. */
  revision?: number;
}

/** What a caller hands the store: a task whose key and file owner the store gives when the caller names none. */
export type BacklogTaskInput = Omit<BacklogTaskRecord, 'key' | 'attachmentsOwner' | 'runState'> &
  Partial<Pick<BacklogTaskRecord, 'key' | 'attachmentsOwner'>>;

/** The wait of a planned run: it has not started and the backlog starts it, `message` says what it waits for. */
export function plannedReason(message: string): StateReason {
  return { code: REASON.notStarted, message, on: 'backlog' };
}

/** The change of one run row, as `RunRepository.change` makes it. */
export type RowChange = (key: string, apply: (run: RunEntity) => void) => Promise<RunEntity>;

/** A change of a run row that tells the backlog what its task was and is, as `BacklogRepository.noting` does. */
export type TaskNoting = <T>(key: string, change: () => Promise<T>) => Promise<T>;

/** Whether the row is a run queued for its turn: a start with no claim yet, of a backlog task or of a part. */
export function isUnclaimedStart(run: TaskStateRow): boolean {
  const { state, reason } = storedState(run);
  return state === 'waiting' && reason?.code === REASON.queued;
}

/**
 * Hands an unclaimed start back to the wait its run had before it was queued, which gives its place back: the planned
 * wait of a backlog task, no reason for a part, which the stall watch starts again. In one change of the row, and only
 * while the row is still an unclaimed start (`isUnclaimedStart`), it writes that wait; otherwise it writes nothing.
 * True when the row is a planned task after the change.
 */
export async function handBackStart(change: RowChange, noting: TaskNoting, key: string): Promise<boolean> {
  const row = await noting(key, () =>
    change(key, (run) => {
      if (!isUnclaimedStart(run)) return;
      writeRunState(run, { status: 'waiting', ...(run.parentRunId === null ? { reason: plannedReason('') } : {}) });
    }),
  );
  return isPlannedRun(row);
}

/** Whether the run row is a planned run: a task that has not started. */
export function isPlannedRun(run: TaskStateRow): boolean {
  const { state, reason } = storedState(run);
  return isPlanned(state, reason);
}

/** The state columns of a planned run that say `note` as what it waits for. Nothing changes when it already says it. */
export function plannedWait(run: RunEntity, note: string, at: string): Partial<RunEntity> {
  return storedState(run).reason?.message === note ? {} : waitColumns(run, plannedReason(note), at);
}

/** The status a task shows: the settled one it keeps, `waiting` while its run is planned, else its run's own. */
export function statusOf(run: TaskStateRow): SubtaskStatus {
  const kept = run.taskStatus as SubtaskStatus | null;
  if (kept !== null && settled({ status: kept })) return kept;
  if (isPlannedRun(run)) return 'waiting';
  return runTaskStatus(taskRunStateOf(run));
}

/**
 * Whether the run of a task has started: it is not planned, and it is not a task skipped before it started, whose
 * ended run no start ever took.
 */
export function isStartedRun(run: TaskStateRow & Pick<RunEntity, 'ownerSince' | 'agentCalls'>): boolean {
  return !isPlannedRun(run) && !(run.taskStatus === 'skipped' && run.ownerSince === null && run.agentCalls === 0);
}

/** The task a run holds, with the slugs of the tasks it depends on and the ones among them that the file chain made. */
export function toTask(run: RunEntity, depends: string[], chained: string[]): BacklogTaskRecord {
  const { state, reason } = storedState(run);
  const planned = isPlannedRun(run);
  const started = isStartedRun(run);
  return {
    id: run.id,
    key: run.key,
    backlogId: run.backlogId as number,
    milestoneId: run.milestoneId,
    slug: run.taskId as string,
    title: run.title ?? '',
    description: run.prompt ?? '',
    repositories: storedProjects(run.projects),
    covers: JSON.parse(run.covers) as string[],
    depends: [...depends, ...(JSON.parse(run.dependsRefs) as string[])],
    chained,
    files: JSON.parse(run.files) as string[],
    proof: JSON.parse(run.proof) as string[],
    manual: run.manual,
    fixesMain: run.fixesMain,
    tunesChecks: run.tunesChecks,
    status: statusOf(run),
    runKey: started ? run.key : null,
    runState: started ? state : null,
    attachments: JSON.parse(run.attachments) as AttachmentRef[],
    attachmentsOwner: run.attachmentsOwner,
    note: planned ? (reason?.message ?? '') : run.taskNote,
    runNow: run.runNow,
    mergeOk: run.mergeOk,
    merged: JSON.parse(run.merged) as Record<string, string>,
    madeBy: (run.madeBy ?? 'person') as TaskMadeBy,
    position: run.position ?? 0,
    createdAt: run.createdAt,
    revision: run.taskRevision,
  };
}

/** The columns the task owns, at any time of its run. `refs` are the depends that no task of the backlog holds. */
export function taskColumns(record: BacklogTaskInput, refs: string[]): Partial<RunEntity> {
  return {
    backlogId: record.backlogId,
    milestoneId: record.milestoneId,
    taskId: record.slug,
    position: record.position,
    covers: JSON.stringify(record.covers),
    dependsRefs: JSON.stringify(refs),
    files: JSON.stringify(record.files),
    proof: JSON.stringify(record.proof),
    manual: record.manual,
    fixesMain: record.fixesMain,
    tunesChecks: record.tunesChecks,
    madeBy: record.madeBy,
    mergeOk: record.mergeOk,
    runNow: record.runNow,
    attachments: JSON.stringify(record.attachments),
    attachmentsOwner: record.attachmentsOwner,
    taskStatus: record.status === 'merged' || record.status === 'skipped' ? record.status : null,
    merged: JSON.stringify(record.merged),
  };
}

/**
 * The columns that name a task's run and say what it does: its title, prompt and projects. A planned run takes them
 * from the task; a started run keeps its own, and takes the task's only for one it has none of.
 */
export function plannedColumns(
  record: BacklogTaskInput,
  run?: RunEntity,
): Pick<RunEntity, 'title' | 'prompt' | 'projects'> {
  const columns = { title: record.title, prompt: record.description, projects: renderProjects(record.repositories) };
  if (run === undefined || isPlannedRun(run)) return columns;
  return {
    title: run.title || columns.title,
    prompt: run.prompt || columns.prompt,
    projects: storedProjects(run.projects).length > 0 ? run.projects : columns.projects,
  };
}
