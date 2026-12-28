import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/states/run-state';
import { statusOf } from '../backlog/task-rows';
import type { TaskStateRow } from '../run-state';

/** What the runs statement reads of a run that holds a task of a backlog; the milestone fields are null for a task with no milestone. */
export interface StatsTaskRow {
  id: number;
  key: string;
  taskId: string;
  backlogId: number;
  backlogName: string;
  milestoneId: number | null;
  milestoneNumber: number | null;
  milestoneTitle: string | null;
  milestoneStatus: MilestoneStatus | null;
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
  /** When the run's owner took it; read, with `agentCalls` and `eta`, only for a task of an active milestone, which the estimate reads: null for the others. */
  ownerSince: string | null;
  /** How many agent calls the run made; null for a task whose milestone is not active. */
  agentCalls: number | null;
  /** The run's stored estimate; null with none stored or for a task whose milestone is not active. */
  eta: string | null;
}

/** A task row of a task that is in a milestone: its milestone fields are set. */
type MilestoneTaskRow = StatsTaskRow & {
  milestoneId: number;
  milestoneNumber: number;
  milestoneTitle: string;
  milestoneStatus: MilestoneStatus;
};

/** Whether the task is in a milestone; a task with none is a backlog item. */
export const inMilestone = (row: StatsTaskRow): row is MilestoneTaskRow => row.milestoneId !== null;

/** The unit separator that `taskRows` joins the slugs of a task's dependencies with. */
const SLUG_SEPARATOR = String.fromCharCode(31);

/** The rows of the tasks of an active milestone. */
export const activeRowsOf = (rows: readonly StatsTaskRow[]): MilestoneTaskRow[] =>
  rows.filter(inMilestone).filter((row) => row.milestoneStatus === 'active');

/** What a task row tells of its task: its status, and the slugs of the tasks it depends on, resolved and not yet. */
export function statusAndDepends(row: StatsTaskRow): { status: SubtaskStatus; depends: string[] } {
  return {
    status: statusOf(row.taskState),
    depends: [
      ...(row.dependencySlugs === null ? [] : row.dependencySlugs.split(SLUG_SEPARATOR)),
      ...(JSON.parse(row.dependsRefs) as string[]),
    ],
  };
}
