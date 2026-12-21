import type { BacklogView } from '@contract/backlog/backlog';
import { settled } from '@contract/steps/subtask';

/** The tasks with no milestone: `total` counts them all, `open` those not merged or skipped yet. */
export interface BacklogItems {
  open: number;
  total: number;
}

/** The tasks of a backlog with no milestone, or null when there are none, so the Backlog items pill is not shown. */
export function backlogItems(view: BacklogView | null): BacklogItems | null {
  const items = view?.tasks.filter((task) => task.milestone === null) ?? [];
  if (items.length === 0) return null;
  return { open: items.filter((task) => !settled(task)).length, total: items.length };
}

/** The milestone a task row names: `M8`, or `Backlog items` for a task with no milestone. */
export function milestoneWord(milestone: number | null): string {
  return milestone === null ? 'Backlog items' : `M${milestone}`;
}
