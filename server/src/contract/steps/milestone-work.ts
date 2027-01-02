import { settled, type Subtask } from './subtask';

/** A milestone's work is done when it has a task and every task is merged or skipped. */
export function milestoneWorkDone(tasks: Pick<Subtask, 'status'>[]): boolean {
  return tasks.length > 0 && tasks.every(settled);
}
