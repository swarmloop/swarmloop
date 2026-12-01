import type { OverviewRange } from '../../../contract/api';
import type {
  FamilyRows,
  StatsDoneRow,
  StatsLoopRow,
  StatsRunRow,
  StatsStepRow,
} from '../../../history/stats/stats.repository';
import type { StatsTurnRow } from '../../../history/stats/turns';
import { localDay } from '../../done-lately/local-day';
import { bucketsOf, shiftDay } from '../../stats/counting';
import { returnsOf } from '../../stats/returns';
import { firstTryOf } from '../period/facts';
import { moneyOf, spendOf } from '../period/money';
import { RANGE_DAYS, type CountWindow } from '../period/period';
import { mergedTaskIds, unitValuesOf, type UnitValues } from '../period/units';

/** Money is kept in whole micro-dollars, so a total moved by differences equals one added at once. */
export const MICRO = 1_000_000;

/** What a figure is counted for: the range, the time zone, when the range starts (null for all time) and today. */
export interface FigureQuery {
  range: OverviewRange;
  tzOffset: number;
  since: string | null;
  to: string;
}

export interface MicroBucket {
  usd: number;
  returns: number;
  merged: number;
}

/** What the buckets and the spend groups of a family or a turn add to the totals. */
interface Contribution {
  buckets: Map<string, MicroBucket>;
  groups: { reviewers: number; planning: number; code: number; backlogPlanner: number };
}

/** The rows of one family: its runs, the done ones, its step rows and its loop rows. */
export type FamilyReading = Pick<FamilyRows, 'runs' | 'doneRuns' | 'steps' | 'loops'>;

export interface FamilyContribution extends Contribution {
  runIds: number[];
  keys: string[];
  reasons: Map<string, number>;
  firstTry: { merged: number; firstTry: number };
  /** The values of the tasks and epics merged, their spend rounded to a micro-dollar. */
  units: UnitValues;
}

export interface TurnContribution extends Contribution {
  id: number;
  milestoneId: number | null;
  /** The turn's whole spend, whenever it ended. */
  usd: number;
  finishedAt: string;
}

const micro = (usd: number): number => Math.round(usd * MICRO);

/** The return rows recorded inside the window's days: a return counts when it is recorded. */
function returnsIn(loops: StatsLoopRow[], window: CountWindow): StatsLoopRow[] {
  return loops.filter(({ createdAt }) => {
    const day = localDay(createdAt, window.tzOffset);
    return day >= window.from && day <= window.to;
  });
}

/**
 * The runs the units and the first-try fact count: the top-level runs done in the range, whenever they were created,
 * and their subtasks, the same runs whose merges the period counts.
 */
function mergedInRange({ runs, doneRuns }: { runs: StatsRunRow[]; doneRuns: StatsDoneRow[] }): StatsRunRow[] {
  const done = new Set(doneRuns.map(({ id }) => id));
  return runs.filter(
    (run) =>
      done.has(run.id) || (run.parentRunId !== undefined && run.parentRunId !== null && done.has(run.parentRunId)),
  );
}

/** The first and the last local day of the instants; today for none. */
interface Span {
  first: string;
  last: string;
}

function spanOf(instants: string[], query: FigureQuery): Span {
  const days = instants.map((at) => localDay(at, query.tzOffset)).sort();
  return days.length === 0 ? { first: query.to, last: query.to } : { first: days[0], last: days[days.length - 1] };
}

/**
 * The window a contribution is counted over: today's hours, or the days of its own records inside the range, so only
 * buckets that can hold a record are made. A record outside the range's days is left out by the window.
 */
function contributionWindow(query: FigureQuery, { first, last }: Span): CountWindow {
  const { range, tzOffset, to } = query;
  if (range === 'day') return { from: to, to, tzOffset, unit: 'hour' };
  const days = RANGE_DAYS[range];
  const lower = days > 0 ? shiftDay(to, 1 - days) : first;
  return { from: first > lower ? first : lower, to: last < to ? last : to, tzOffset, unit: 'day' };
}

function bucketsInMicro(
  rows: { steps: Pick<StatsStepRow, 'usd' | 'finishedAt'>[]; turns: Pick<StatsTurnRow, 'usd' | 'finishedAt'>[] } & {
    doneRuns: StatsDoneRow[];
    loops: StatsLoopRow[];
  },
  window: CountWindow,
): Map<string, MicroBucket> {
  const buckets = new Map<string, MicroBucket>();
  for (const { key, usd, returns, merged } of bucketsOf(rows, window)) {
    if (usd !== 0 || returns !== 0 || merged !== 0) buckets.set(key, { usd: micro(usd), returns, merged });
  }
  return buckets;
}

/** What one family adds to the figures of the query: the family's own records, counted by the one rule. */
export function contributionOf(
  family: FamilyReading,
  durations: ReadonlyMap<number, number>,
  query: FigureQuery,
): FamilyContribution {
  const doneRuns = family.doneRuns.filter(({ doneAt }) => query.since === null || (doneAt as string) >= query.since);
  const { steps, loops } = family;
  const span = spanOf(
    [
      ...steps.map(({ finishedAt }) => finishedAt),
      ...doneRuns.map(({ doneAt }) => doneAt as string),
      ...loops.map(({ createdAt }) => createdAt),
    ],
    query,
  );
  const window = contributionWindow(query, span);
  const money = moneyOf({ steps, turns: [] }, window);
  const merged = mergedInRange({ runs: family.runs, doneRuns });
  const runUsd = new Map<number, number>();
  for (const { runId, usd } of steps) runUsd.set(runId, (runUsd.get(runId) ?? 0) + usd);
  const units = unitValuesOf(merged, {
    usdOf: (id) => runUsd.get(id) ?? 0,
    workMsOf: (id) => durations.get(id) ?? 0,
  });
  return {
    runIds: [
      ...new Set([...family.runs.map(({ id }) => id), ...steps.map((s) => s.runId), ...loops.map((l) => l.runId)]),
    ],
    keys: family.runs.map(({ key }) => key),
    buckets: bucketsInMicro({ steps, turns: [], doneRuns, loops }, window),
    groups: {
      reviewers: micro(money.reviewers),
      planning: micro(money.planning),
      code: micro(money.code),
      backlogPlanner: 0,
    },
    reasons: new Map(returnsOf(returnsIn(loops, window)).reasons.map(({ name, returns }) => [name, returns])),
    // A task is first try when none of its returns, recorded whenever, was sent back: all its loop rows are read.
    firstTry: firstTryOf(mergedTaskIds(merged), loops),
    units: {
      tasks: units.tasks.map((task) => ({ ...task, usd: micro(task.usd) / MICRO })),
      epics: units.epics.map((epic) => ({ ...epic, usd: micro(epic.usd) / MICRO })),
    },
  };
}

/** What one backlog planner turn adds: its spend at the instant its last launch ended, and its cost for its milestone. */
export function turnContributionOf(turn: StatsTurnRow, query: FigureQuery): TurnContribution {
  const window = contributionWindow(query, spanOf([turn.finishedAt], query));
  return {
    id: turn.id,
    milestoneId: turn.milestoneId,
    usd: micro(turn.usd),
    finishedAt: turn.finishedAt,
    buckets: bucketsInMicro({ steps: [], turns: [turn], doneRuns: [], loops: [] }, window),
    groups: { reviewers: 0, planning: 0, code: 0, backlogPlanner: micro(spendOf([], [turn], window)) },
  };
}
