import type { RunRow } from '../../../history/runs/reads/listed-runs';
import type { RunSummary } from '../../../contract/api';

/** An epic's cost: the run's own spend and the spend its subtasks added to its row. */
export function epicUsd(run: Pick<RunRow, 'spentUsd' | 'subtasksUsd'>): number {
  return run.spentUsd + run.subtasksUsd;
}

/**
 * The epic totals of a run with subtask runs: its cost from its own kept columns, and the wall clock from its start to its end.
 * The subtask runs only say whether it has subtasks and whether one still runs; none of their cost is read. Empty without subtasks.
 */
export function epicTotal<Child extends Pick<RunRow, 'status' | 'updatedAt'>>(
  run: RunRow,
  children: Child[],
  now: number,
): Pick<RunSummary, 'epic'> {
  if (children.length === 0) {
    return {};
  }
  const all = [run, ...children];
  const end = all.some((item) => item.status === 'running')
    ? now
    : Math.max(...all.map((item) => Date.parse(item.updatedAt)));
  return {
    epic: {
      usd: epicUsd(run),
      durationMs: Math.max(0, end - Date.parse(run.createdAt)),
    },
  };
}
