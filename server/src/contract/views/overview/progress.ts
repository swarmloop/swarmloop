import type { BacklogMilestoneCost } from '../../backlog/backlog';

/** The active milestone of one backlog, as Where we are shows it. */
export interface OverviewMilestone {
  /** The name of the backlog. */
  backlog: string;
  number: number;
  title: string;
  /** Task counts of the milestone; `total` is their sum and `percent` is merged over total, 0 to 100. */
  merged: number;
  running: number;
  waiting: number;
  /** Tasks that cannot start because a task they depend on failed or was dropped. */
  blocked: number;
  total: number;
  percent: number;
  /** What the milestone cost, in dollars: its tasks' runs and the backlog planner's turns, each counted once. */
  cost: BacklogMilestoneCost;
  /** The keys of the tasks that start next, in the order they start. */
  upNext: string[];
}

/** One task of a running epic. */
export interface OverviewRunTask {
  key: string;
  title: string;
  /** What the task does now, in a plain word: Implementing, Reviewing, Checks, CI or `Waits for <task>`. */
  doing: string;
  usd: number;
  /** When the task should be done (ISO), or null when there is no estimate. */
  etaAt: string | null;
  /** True when the task has run longer than every earlier run in its step: it has no time, and says so. */
  takesLonger: boolean;
}

/** A top-level run that is running or waits for its subtasks, as Running now shows it. */
export interface OverviewRun {
  key: string;
  title: string;
  kind: 'task' | 'epic';
  /** The number of tasks inside an epic; 0 for a task. */
  taskCount: number;
  /** When the run started (ISO). */
  startedAt: string;
  /** When the run should be done (ISO), or null when there is no estimate. */
  etaAt: string | null;
  /** True when the run has run longer than every earlier run in its step: it has no time, and says so. */
  takesLonger: boolean;
  /** What the run spent so far, its subtasks included, in dollars. */
  usd: number;
  /** An epic's own spend (planning, research, merging) in dollars; 0 for a task. */
  ownUsd: number;
  /** The tasks of an epic; empty for a task. */
  tasks: OverviewRunTask[];
}
