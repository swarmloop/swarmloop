import type { RunSummary } from '@contract/api';
import { needsYou, nested } from '@contract/views/run-list';

/**
 * The top-level runs of the selected backlog in panel order, and each kept epic's subtasks in the order they came.
 * The backlog label is the top run's: a subtask run carries none of its own, so only the tops are narrowed.
 */
export function panelOrder(
  runs: RunSummary[],
  backlogName: string | null,
): { tops: RunSummary[]; children: Map<string, RunSummary[]> } {
  const { tops, children } = nested(runs);
  const mine = tops.filter((run) => backlogName !== null && run.backlog?.name === backlogName);
  const ordered = mine.sort(
    (left, right) =>
      Number(needsYou(right)) - Number(needsYou(left)) || Date.parse(right.createdAt) - Date.parse(left.createdAt),
  );
  return { tops: ordered, children };
}
