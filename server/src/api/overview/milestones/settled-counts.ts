import { countStatuses, type StatusCounts } from '../../../contract/steps/status-counts';
import type { SubtaskStatus } from '../../../contract/steps/subtask';
import type { SettledTasks } from '../../../history/kept-figures/units/unit-reads';

/** The counts of `statuses` and of the settled tasks counted by the database: skipped left out, the merged ones merged. */
export function countsWithSettled(statuses: readonly SubtaskStatus[], settled: readonly SettledTasks[]): StatusCounts {
  const counts = countStatuses(statuses);
  const merged = settled.reduce((sum, group) => sum + (group.status === 'merged' ? group.count : 0), 0);
  return { ...counts, merged: counts.merged + merged, total: counts.total + merged };
}
