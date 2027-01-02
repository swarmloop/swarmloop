import type { BacklogView } from '@contract/backlog/backlog';

export type Task = BacklogView['tasks'][number];

/** The drag group of the tasks of one milestone, or of the backlog items when `number` is null. */
export function taskGroupKey(number: number | null): string {
  return number === null ? 'tasks:items' : `tasks:M${number}`;
}

/** The attributes that make an element the last place of a drag group: a drop there is read by `useRowDrag`, and the server puts a position past the end last. */
export function lastPlaceOf(number: number | null): { 'data-drag-group': string; 'data-drag-index': number } {
  return { 'data-drag-group': taskGroupKey(number), 'data-drag-index': Number.MAX_SAFE_INTEGER };
}

/** The milestone a task drag group stands for: its number, null for the backlog items. */
export function groupMilestone(key: string): number | null {
  return key === 'tasks:items' ? null : Number(key.slice('tasks:M'.length));
}

/** The tasks of one milestone by position, or the backlog items when `number` is null. */
export function groupTasks(view: BacklogView, number: number | null): Task[] {
  return view.tasks.filter((task) => task.milestone === number).sort((a, b) => a.position - b.position);
}
