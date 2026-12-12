import type { OverviewMilestone, OverviewRun } from './progress';
import type { OverviewScope } from './scopes';

/** The range of the Overview: today, the last 7 days, the last 30 days, or everything. */
export type OverviewRange = 'day' | 'week' | '30d' | 'all';

/** One bar of the period's chart. */
export interface OverviewBucket {
  /** The start of the local hour (range `day`) or local day (the other ranges), as an ISO time. */
  start: string;
  /** What the chart writes under the bar. */
  label: string;
  /** Dollars spent in the bucket. */
  usd: number;
  /** Tasks merged in the bucket. */
  merged: number;
  /** True for an hour that has not begun; it has no spend. */
  future: boolean;
}

/** The period in one sentence and its chart. */
export interface OverviewPeriod {
  /** The first local day of the range as an ISO time. */
  from: string;
  merged: number;
  /** The range's spend in dollars: the sum of its buckets. */
  usd: number;
  /** Returns recorded in the range. */
  returns: number;
  /** Returns per merged task; 0 when nothing merged. */
  returnsPerTask: number;
  /** 24 hours for `day`, local days for the other ranges. */
  buckets: OverviewBucket[];
  /** The index in `buckets` of the busiest hour or day, or null when none spent. */
  busiest: number | null;
}

/** Counts and costs of the tasks and the epics merged in the range. */
export interface OverviewUnits {
  tasks: { count: number; averageUsd: number; medianUsd: number; medianMs: number };
  epics: {
    count: number;
    /** The median number of tasks inside an epic. */
    medianTasks: number;
    /** The cost of an epic with all its tasks, in dollars. */
    averageUsd: number;
    medianUsd: number;
    medianMs: number;
  };
}

/** One source of returns: checks, CI or a reviewer. One return can name several sources. */
export interface OverviewReturnSource {
  name: string;
  kind: 'check' | 'reviewer';
  count: number;
  /** True for a reviewer that no longer exists; its returns in the range show under its own name. */
  retired: boolean;
}

/** The range's spend in dollars, split in four groups that add up to it. */
export interface OverviewMoney {
  /** The reviewers and their report. */
  reviewers: number;
  /** Writing code and fixing returns. */
  code: number;
  /** Planning and research. */
  planning: number;
  /** The backlog planner's turns. */
  backlogPlanner: number;
}

/** The three facts of Worth knowing. */
export interface OverviewFacts {
  /** Tasks merged on the first try in the range, and the all-time share as `1 in N` (null with no merge yet). */
  firstTry: { merged: number; firstTry: number; allTimeOneIn: number | null };
  /** How many tasks an epic costs: average epic cost over average task cost, with the median times; null without an epic. */
  epicInTasks: { ratio: number; epicUsd: number; taskUsd: number; epicMs: number; taskMs: number } | null;
  /** The priciest epic of all time, or null without an epic. */
  priciestEpic: { key: string; title: string; tasks: number; hours: number; returns: number; usd: number } | null;
}

/** What `GET /overview` answers and the `overview` event sends. */
export interface OverviewView {
  range: OverviewRange;
  running: { runs: OverviewRun[]; more: number };
  milestones: OverviewMilestone[];
  period: OverviewPeriod;
  units: OverviewUnits;
  /** The largest first. */
  returns: OverviewReturnSource[];
  money: OverviewMoney;
  facts: OverviewFacts;
  /** One entry per backlog in backlog id order, then All backlogs with `backlog: null`. */
  scopes: OverviewScope[];
}
