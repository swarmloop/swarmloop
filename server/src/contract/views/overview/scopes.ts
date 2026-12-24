import type { MilestoneStatus } from '../../backlog/backlog';
import type { StatusCounts } from '../../steps/status-counts';

/** The tasks of a milestone, or of several milestones summed: the top-level runs whose milestone is theirs. */
export interface OverviewTaskCounts {
  /** Tasks merged. */
  merged: number;
  /** Tasks running or green. */
  running: number;
  /** Every other counted status, blocked included. */
  waiting: number;
  /** Merged, running and waiting together; skipped tasks are left out. */
  total: number;
  /** round(merged / total * 100); 0 when total is 0. */
  percent: number;
  /** Task runs that are epics. */
  epics: number;
  /** The subtasks of those epics. */
  subtasks: number;
  /** The repository count of the scope's backlogs. */
  repositories: number;
}

/** How long a milestone has run, from its first task run that is not planned to its end. */
export interface OverviewTime {
  /** The earliest creation of its task runs that are not planned; null while none started. */
  startedAt: string | null;
  /** The latest merge of a finished milestone, else the expected end; null when there is no estimate. */
  endAt: string | null;
  /** True for an accepted milestone, or for sums where every milestone is finished. */
  finished: boolean;
  /** Now minus startedAt, or endAt minus startedAt when finished; null before the start. */
  elapsedMs: number | null;
  /** The milestone estimate the backlog view uses; null when finished or without an estimate. */
  leftMs: number | null;
  /** round(elapsed / (elapsed + left) * 100); 100 when finished; null without an estimate. */
  percentOfTime: number | null;
  /** Plain words for why there is no end, e.g. 'no estimate while a task waits for you'; null otherwise. */
  noEstimate: string | null;
}

/** The three price tiles: the milestone's total and the averages of a finished epic and subtask. */
export interface OverviewMoneyTiles {
  /** What the tasks and the planner turns of the milestone cost, in dollars, with the milestone's time. */
  total: { usd: number; tasksUsd: number; plannerUsd: number; ms: number | null };
  /** The average of merged epics, their own steps and subtasks included; null without one. */
  epic: { usd: number; ms: number | null; finished: number; subtasks: number } | null;
  /** The average of merged subtasks of epics; null without one. */
  subtask: { usd: number; ms: number | null; finished: number } | null;
}

/** Returns before main, by source; each counts the returns of the kept families of the milestone. */
export interface OverviewSentBack {
  /** Returns from code review. */
  review: number;
  /** Returns from the checks. */
  checks: number;
  /** Returns from the pipeline. */
  pipeline: number;
  /** The sum of the three. */
  total: number;
}

/** All the figures of one milestone, or of several summed over the union of their units. */
export interface OverviewBlock {
  tasks: OverviewTaskCounts;
  time: OverviewTime;
  money: OverviewMoneyTiles;
  sentBack: OverviewSentBack;
}

/** One milestone of a backlog with its figures and its words, word for word from the backlog. */
export interface OverviewMilestonePick {
  number: number;
  title: string;
  goal: string;
  status: MilestoneStatus;
  block: OverviewBlock;
}

/** What the state chip says: nothing waits, runs wait for a person, or a readiness item or task is blocked. */
export type OverviewState = { kind: 'moving' } | { kind: 'waits'; count: number } | { kind: 'blocked'; why: string };

/** The latest main event of each repository of the scope's backlogs. */
export interface OverviewMain {
  repositories: number;
  /** The repositories whose latest main event is main-red. */
  red: string[];
  /** The repositories whose latest main event is main-green. */
  green: number;
  /** The repositories with no main event yet. */
  unchecked: number;
}

/** One run of Working now: a task with its steps, or an epic with its subtasks. */
export interface OverviewWorking {
  key: string;
  title: string;
  /** The slug of the run's backlog task; null when the run holds none. */
  slug: string | null;
  /** When the run started. */
  startedAt: string;
  usd: number;
  /** The returns kept for the run's family. */
  sentBack: number;
  /** The step ids of a task and the index of the current one; null for an epic. */
  steps: { names: string[]; current: number } | null;
  /** The subtask counts of an epic; null for a task. */
  subtasks: { merged: number; running: number; waiting: number; total: number } | null;
}

/** The Overview for one backlog, or for All backlogs (`backlog: null`). */
export interface OverviewScope {
  backlog: string | null;
  /** The percent of the active milestone; null with none. */
  activePercent: number | null;
  activeMilestone: number | null;
  state: OverviewState;
  /** The latest merge of a task of the scope; null before the first. */
  lastMergeAt: string | null;
  /** Now minus lastMergeAt; null before the first merge. */
  sinceMergeMs: number | null;
  main: OverviewMain;
  /** The running top-level runs of the scope, newest first, and how many there are. */
  working: { runs: OverviewWorking[]; count: number };
  /** Every milestone but the proposed, by number; empty for All backlogs. */
  milestones: OverviewMilestonePick[];
  /** The same blocks summed over the scope's milestones. */
  all: OverviewBlock;
  /**
   * The tasks of the scope's backlogs with no milestone, counted as a milestone's tasks are: skipped left out of the
   * total. Null when there is none.
   */
  items: StatusCounts | null;
}
