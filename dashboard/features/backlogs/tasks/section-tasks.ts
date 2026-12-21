import type { BacklogView } from '@contract/backlog/backlog';
import { settled } from '@contract/steps/subtask';
import type { Task } from '../drag/milestone-groups';

/** The tasks of the three sections of the Backlog page. */
interface SectionTasks {
  /** Tasks whose run started and is not settled. */
  running: Task[];
  /** Tasks not started, in milestone then position order. */
  upNext: Task[];
  /** Merged tasks, the latest first, then the skipped ones. */
  merged: Task[];
}

/** What the Backlog page lists: one milestone's number, the tasks with no milestone (`items`), or every task (`all`). */
export type TaskSelection = number | 'all' | 'items';

function byPlace(a: Task, b: Task): number {
  return (a.milestone ?? Infinity) - (b.milestone ?? Infinity) || a.position - b.position;
}

function isSelected(task: Task, selection: TaskSelection): boolean {
  if (selection === 'all') return true;
  if (selection === 'items') return task.milestone === null;
  return task.milestone === selection;
}

/** The tasks of the selection, split into the page's sections. */
export function sectionTasks(view: BacklogView, selection: TaskSelection): SectionTasks {
  const tasks = view.tasks.filter((task) => isSelected(task, selection)).sort(byPlace);
  const mergedAt = (task: Task): number => (task.mergedAt === null ? 0 : Date.parse(task.mergedAt));
  return {
    running: tasks.filter((task) => task.runKey !== null && !settled(task)),
    upNext: tasks.filter((task) => task.runKey === null && !settled(task)),
    merged: [
      ...tasks.filter((task) => task.status === 'merged').sort((a, b) => mergedAt(b) - mergedAt(a)),
      ...tasks.filter((task) => task.status === 'skipped'),
    ],
  };
}
