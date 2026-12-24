import type { ServerStallKind } from '../states/server-stall';

/** How a run ended up, for the statistics: done, still going (running, waiting, stopped), or failed (failed, blocked). */
export type RunOutcome = 'done' | 'active' | 'failed';

/** One local day of the statistics range. Runs count by the day they started; spend and returns by the day they happened. */
export interface StatsDay {
  day: string;
  done: number;
  active: number;
  failed: number;
  /** Epics and tasks that started on the day, by outcome. */
  epics: Record<RunOutcome, number>;
  tasks: Record<RunOutcome, number>;
  usd: number;
  returns: number;
  /** Done runs of the day that were merged, and that were closed without a merge. Both are also in `done`. */
  merged: number;
  closed: number;
  /** Median time from done to merge of the day's merged runs; null without one. */
  medianToMergeMs: number | null;
  /** Server stalls of the day by kind, and the time they took, counted by the local day the stall started. */
  stalls: Record<ServerStallKind, number>;
  stalledMs: number;
}

/**
 * The figures of one unit of work. An epic is a run with subtasks (cost: its own spend and its subtasks'; time: its start
 * to its done). A task is a run without subtasks, alone or a subtask (its own cost and working time). `finished`,
 * `active` and `failed` count by outcome. The medians, `back` (units that came back at least once) and `medianReturns`
 * are over the finished ones; a median is null, or 0 for cost, without one.
 */
export interface StatsUnit {
  finished: number;
  active: number;
  failed: number;
  medianUsd: number;
  medianMs: number | null;
  back: number;
  medianReturns: number | null;
}

/** Spend and tokens of one step, model, effort or agent. `count` is visits for steps, models and efforts, runs for agents. */
export interface StatsShare {
  name: string;
  usd: number;
  tokens: number;
  count: number;
}

export interface StatsRun {
  key: string;
  name: string;
  /** A short title for a person: at most 70 characters, no markdown. */
  title: string;
  status: string;
  outcome: RunOutcome;
  /** An epic when the run has subtasks (its figures include theirs), else a task. */
  kind: 'epic' | 'task';
  usd: number;
  returns: number;
  /** Bash tool calls of the run that changed files through a script or `sed -i`. */
  shellEdits: number;
  durationMs: number;
  createdAt: string;
}

/** One source of returns. A `checks` reason lists the commands that failed most. */
export interface StatsReason {
  name: string;
  returns: number;
  commands?: { name: string; returns: number }[];
}

/** `only`: CI failed where the checks had passed, with the jobs that did it. `withChecks`: the rest. */
export interface StatsCiReturns {
  only: number;
  withChecks: number;
  jobs: { name: string; returns: number }[];
}

export interface StatsTotals {
  runs: number;
  done: number;
  active: number;
  failed: number;
  usd: number;
  tokensIn: number;
  tokensOut: number;
  /** Times a reviewer sent the work back to implementation. */
  reviewReturns: number;
  /** Every return by the loop counter that sent it back (`checks`, `review`, `pipeline`, ...), most first. */
  returnsByKind: { kind: string; returns: number }[];
  /** Times the CI pipeline sent the work back. */
  pipelineReturns: number;
  /** Done runs that never went back. */
  firstPass: number;
  /** Launches that ended on a provider usage limit. A limited launch is no attempt of its step. */
  limits: number;
  /** Time the agents worked, summed over steps. */
  agentMs: number;
  /** Median working time of a done run; null without one. */
  medianDoneMs: number | null;
  /** Done runs whose merge requests were merged, and whose were closed without a merge. Both are also in `done`. */
  merged: number;
  closed: number;
  /** Median time from done to merge of the merged runs; null without one. */
  medianToMergeMs: number | null;
  /** Requirement ids the requirements reviewer's last round marked met, over the merged counted runs of the range. */
  requirementsMet: number;
  /** All requirement ids of those runs. A run without per-id statuses adds nothing to either count. */
  requirementsTotal: number;
  /** Returns (reviewers, checks, CI) in the merged counted runs of the range, subtasks included. */
  caughtAndFixed: number;
  /** Prompts of runs a person started, answers with a person, and person plan-chat and backlog-chat messages written in the range, each counted once. */
  personMessages: number;
  /** The server stalls that began on the days of the range: the sum of the days' stalls, as the server counts it. */
  stalls: {
    count: number;
    stalledMs: number;
    byKind: Record<ServerStallKind, number>;
  };
}

/** The runs started from `from` to `to` (local days, inclusive) and everything they did. */
export interface StatsView {
  from: string;
  to: string;
  totals: StatsTotals;
  epics: StatsUnit;
  tasks: StatsUnit;
  days: StatsDay[];
  steps: StatsShare[];
  models: StatsShare[];
  /** Spend by the effort the visit ran with; a visit that named none is under `runtime default`. */
  efforts: StatsShare[];
  agents: StatsShare[];
  /** Who sent work back: one reviewer per entry, and `pipeline` for CI. */
  reasons: StatsReason[];
  /** Pipeline returns split by whether the checks of the same content had passed. */
  ciReturns: StatsCiReturns;
  /** How many runs went back 0, 1, 2, 3 and 4 or more times. */
  returnsPerRun: { returns: string; runs: number }[];
  /** Every run of the range without a parent, newest first. */
  runs: StatsRun[];
  /** The subtasks that count as tasks (not the skipped ones), newest first, with their own figures. */
  subtasks: StatsRun[];
}
