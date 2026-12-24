import type { SubtaskStatus } from './subtask';

/** Tasks counted by state: the one rule the Overview's blocks and the Backlog page's epics share. */
export interface StatusCounts {
  merged: number;
  running: number;
  waiting: number;
  total: number;
}

/** The counts of `statuses`: skipped left out, running or green is running, the rest waits. */
export function countStatuses(statuses: readonly SubtaskStatus[]): StatusCounts {
  const counted = statuses.filter((status) => status !== 'skipped');
  const merged = counted.filter((status) => status === 'merged').length;
  const running = counted.filter((status) => status === 'running' || status === 'green').length;
  return { merged, running, waiting: counted.length - merged - running, total: counted.length };
}
