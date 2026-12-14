import type { RunEntity } from '../entities';
import type { StatsTaskRow } from './milestone-tasks';

export type StatsRunRow = Pick<RunEntity, 'id' | 'key' | 'prompt' | 'status' | 'runtime' | 'createdAt'> &
  Partial<
    Pick<
      RunEntity,
      'title' | 'parentRunId' | 'state' | 'mergeOutcome' | 'doneAt' | 'startedBy' | 'spentUsd' | 'activeMs'
    >
  > & {
    /** 1 for a planned run: a backlog task that has not started. */
    planned?: number;
    /** The milestone the run holds a task of, or null for a run with none. */
    milestoneId: number | null;
  };

/** A top-level run done in the range, with what a merge counts at its done time. A planned run is never one. */
export type StatsDoneRow = Pick<StatsRunRow, 'id'> & Pick<StatsRunRow, 'state' | 'mergeOutcome' | 'doneAt'>;

/** A row of the runs statement: the first run's time, a run, and what a task of a milestone adds. */
export type FoundRun = { firstRunAt: string | null } & Omit<StatsRunRow, 'id'> & {
    id: number | null;
    /** 1 for a run that holds a task of a milestone. */
    inMilestone?: number | null;
    /** The run's `TaskStateRow` as JSON, set when the tasks of milestones were asked for. */
    taskState?: string | null;
  } & Partial<Omit<StatsTaskRow, 'id' | 'key' | 'taskState'>>;

type FoundRunColumns = Omit<FoundRun, 'firstRunAt' | 'taskState' | 'inMilestone'>;

const TASK_FIELDS = [
  'taskId',
  'position',
  'dependsRefs',
  'dependencySlugs',
  'backlogId',
  'backlogName',
  'milestoneNumber',
  'milestoneTitle',
  'milestoneStatus',
  'taskNote',
] as const;

/** The run's own columns: the ones the tasks of a milestone add are left out. */
function withoutTask(row: object): StatsRunRow {
  const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const field of TASK_FIELDS) {
    delete copy[field];
  }
  return copy as StatsRunRow;
}

/** The task a run row holds, without its state columns. */
function taskOf(row: FoundRunColumns): Omit<StatsTaskRow, 'taskState'> {
  return {
    id: row.id as number,
    key: row.key,
    taskId: row.taskId as string,
    position: row.position ?? null,
    dependsRefs: row.dependsRefs as string,
    dependencySlugs: row.dependencySlugs ?? null,
    backlogId: row.backlogId as number,
    backlogName: row.backlogName as string,
    milestoneId: row.milestoneId,
    milestoneNumber: row.milestoneNumber as number,
    milestoneTitle: row.milestoneTitle as string,
    milestoneStatus: row.milestoneStatus as StatsTaskRow['milestoneStatus'],
    createdAt: row.createdAt,
    doneAt: row.doneAt ?? null,
    planned: row.planned ?? 0,
    taskNote: row.taskNote as string,
  };
}

/**
 * Splits the rows of the runs statement. The runs of the range are those created at `since` or later and, as asked,
 * those done since and the subtasks of those; the runs done since that were created before it are only listed in
 * `doneRuns`; the runs that hold a task of a milestone are `tasks`. A run outside the range that holds such a
 * task is no run of the range.
 */
export function rangeRunsOf(
  found: FoundRun[],
  since: string | null,
  mergedRuns: boolean,
): { firstRunAt: string | null; runs: StatsRunRow[]; doneRuns: StatsDoneRow[]; tasks: StatsTaskRow[] } {
  const rows = found.flatMap(({ firstRunAt: _firstRunAt, id, ...run }) => (id === null ? [] : [{ ...run, id }]));
  const topDone = (run: { parentRunId?: number | null; doneAt?: string | null }): boolean =>
    (run.parentRunId ?? null) === null &&
    (run.doneAt ?? null) !== null &&
    (since === null || (run.doneAt as string) >= since);
  const doneIds = new Set(rows.filter(topDone).map(({ id }) => id));
  const inRange = (run: (typeof rows)[number]): boolean =>
    since === null ||
    run.createdAt >= since ||
    (mergedRuns && (topDone(run) || ((run.parentRunId ?? null) !== null && doneIds.has(run.parentRunId as number))));
  const runs: StatsRunRow[] = [];
  const tasks: StatsTaskRow[] = [];
  for (const row of rows) {
    const { inMilestone, taskState, ...run } = row;
    if (inRange(row)) {
      runs.push(withoutTask(run));
    }
    if (inMilestone) {
      tasks.push({ ...taskOf(run), taskState: JSON.parse(taskState as string) as StatsTaskRow['taskState'] });
    }
  }
  return {
    firstRunAt: found[0]?.firstRunAt ?? null,
    runs,
    doneRuns: rows
      .filter((run) => topDone(run) && !run.planned)
      .map(({ id, state, mergeOutcome, doneAt }) => ({ id, state, mergeOutcome, doneAt })),
    tasks,
  };
}
