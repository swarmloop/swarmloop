import type { RunSummary } from '../../api';

/** How many items Done lately shows. */
export const DONE_SHOWN = 5;

/** One line of Done lately: a finished run, an epic, or an accepted milestone. */
export interface DoneLatelyItem {
  /** The run key, or `${backlog}/${milestone number}` for a milestone. */
  key: string;
  title: string;
  /** What the line opens: a run, or the backlog of a milestone. */
  link: { run: string } | { backlog: string };
  /** The finished run that tells the outcome: the run itself, or the latest finished run of a milestone. */
  run: RunSummary;
  /** The runs whose returns are counted; a run's own line holds its own key first. */
  runKeys: string[];
  /** Milliseconds since the epoch. */
  finishedAt: number;
  durationMs: number;
  usd: number;
  /** The first merge request link of the run as its page shows it; null for a milestone line or a run without one. */
  mergeRequest: string | null;
  /** How many tasks the line holds: 1 for a task, the subtask count for an epic, the sum over its runs for a milestone. */
  tasks: number;
  /** The returns of its runs and their subtasks; a relaunch after a rebase is not one. */
  fixes: number;
  /** What the line is: a task, an epic (a run with subtasks), or a milestone line. */
  kind: 'task' | 'epic' | 'milestone';
  /** True for a milestone: it has no single merge request. */
  milestone: boolean;
}

/** An accepted milestone of a backlog and the run keys of its tasks. */
export interface AcceptedMilestone {
  backlog: string;
  number: number;
  title: string;
  runKeys: string[];
}
