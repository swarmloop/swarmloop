import type { BacklogView } from '../backlog/backlog';
import { settled, type Subtask } from './subtask';

/** A milestone's work is done when it has a task and every task is merged or skipped. */
export function milestoneWorkDone(tasks: Pick<Subtask, 'status'>[]): boolean {
  return tasks.length > 0 && tasks.every(settled);
}

/** How much of one milestone's work is settled, and whether all of it is. */
export function milestoneWork(view: BacklogView, number: number): { settled: number; total: number; done: boolean } {
  const tasks = view.tasks.filter((task) => task.milestone === number);
  return { settled: tasks.filter(settled).length, total: tasks.length, done: milestoneWorkDone(tasks) };
}
