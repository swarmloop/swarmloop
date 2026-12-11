import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/states/run-state';
import { statusOf } from '../backlog/task-rows';
import type { TaskStateRow } from '../run-state';

/** The active milestone of one backlog with its tasks, as the Overview's Where we are reads them. */
export interface ActiveMilestoneRows {
  backlog: string;
  milestone: { id: number; number: number; title: string };
  tasks: {
    key: string;
    slug: string;
    status: SubtaskStatus;
    depends: string[];
    position: number;
    /** The task's own run, planned or started: Up next finds a planned task by it. */
    runKey: string | null;
  }[];
}

/** What the runs statement reads of a run that holds a task of any milestone. */
export interface StatsTaskRow {
  id: number;
  key: string;
  taskId: string;
  backlogId: number;
  backlogName: string;
  milestoneId: number;
  milestoneNumber: number;
  milestoneTitle: string;
  milestoneStatus: MilestoneStatus;
  /** When the run was created. */
  createdAt: string;
  /** When the run was done; null while it is open. */
  doneAt: string | null;
  /** 1 for a planned run: a task that has not started. */
  planned: number;
  /** The note the task holds: its own text; a planned task's reason is the run's state reason. */
  taskNote: string;
  position: number | null;
  dependsRefs: string;
  /** The slugs of the tasks it depends on that are runs of the backlog, joined by the unit separator; null when it has none or its milestone is not active. */
  dependencySlugs: string | null;
  /** The columns of the run that tell the status of the task. */
  taskState: TaskStateRow;
}

const SEPARATOR = String.fromCharCode(31);

/**
 * The active milestone of each backlog and its tasks, from the rows of the runs that hold a task of a milestone (the
 * tasks of the other milestones are left out): ordered by backlog, milestone number, position and id. A backlog with no active milestone gives no entry.
 */
export function activeMilestonesOf(rows: StatsTaskRow[]): ActiveMilestoneRows[] {
  const ordered = rows
    .filter((row) => row.milestoneStatus === 'active')
    .sort(
      (a, b) =>
        a.backlogId - b.backlogId ||
        a.milestoneNumber - b.milestoneNumber ||
        (a.position ?? 0) - (b.position ?? 0) ||
        a.id - b.id,
    );
  const milestones = new Map<number, ActiveMilestoneRows>();
  for (const row of ordered) {
    const entry = milestones.get(row.milestoneId) ?? {
      backlog: row.backlogName,
      milestone: { id: row.milestoneId, number: row.milestoneNumber, title: row.milestoneTitle },
      tasks: [],
    };
    entry.tasks.push({
      key: row.key,
      slug: row.taskId,
      status: statusOf(row.taskState),
      depends: [
        ...(row.dependencySlugs === null ? [] : row.dependencySlugs.split(SEPARATOR)),
        ...(JSON.parse(row.dependsRefs) as string[]),
      ],
      position: row.position ?? 0,
      runKey: row.key,
    });
    milestones.set(row.milestoneId, entry);
  }
  return [...milestones.values()];
}
