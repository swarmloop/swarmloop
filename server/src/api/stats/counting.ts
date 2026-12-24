import type { QuarterRow } from '../../history/kept-figures/figure-reads';
import type { StatsDoneRow, StatsLoopRow, StatsStepRow } from '../../history/stats/stats.repository';
import type { StatsTurnRow } from '../../history/stats/turns';
import { isReturn } from '../../history/visits/loop-detail';
import { localDay, MINUTE_MS } from '../done-lately/local-day';
import { endedBy } from './units';

/**
 * The one counting rule of the statistics. Each record counts once, at one instant, in the viewer's local hour or day:
 * a step's spend when the step finished, a backlog planner turn's when its last launch ended (when it was created for a
 * turn saved before that was stored), a merge when the run is done with a merged outcome, a return when it was
 * recorded. A range's totals are the sum of its buckets.
 */

const DAY_MS = 24 * 60 * MINUTE_MS;

/** Where a step's spend goes in the split of the money: the reviewers' report, planning and research, the planner of a backlog, the rest. */
type SpendGroup = 'reviewers' | 'planning' | 'backlogPlanner' | 'code';

const PLANNING_STEPS: readonly string[] = ['requirements', 'research', 'plan', 'plan-improve'];

/** The group of an agent step's spend. The backlog planner's turns are no step: they are always `backlogPlanner`. */
export function spendGroupOf(step: string): Exclude<SpendGroup, 'backlogPlanner'> {
  // The review step, each reviewer's visit (`code-review-<reviewer>`) and the report (`code-review-report`).
  if (step === 'code-review' || step.startsWith('code-review-')) return 'reviewers';
  return PLANNING_STEPS.includes(step) ? 'planning' : 'code';
}

type BucketUnit = 'hour' | 'day';

/** What one bucket holds: the dollars spent, the returns recorded and the runs merged in it. */
interface Counted {
  usd: number;
  returns: number;
  merged: number;
}

interface CountBucket extends Counted {
  /** The local day `YYYY-MM-DD`, or the local hour `YYYY-MM-DDTHH`. */
  key: string;
}

/** What the rule counts: the step rows, the turns, the runs done and the loop rows of a range. */
export interface CountedRows {
  steps: Pick<StatsStepRow, 'usd' | 'finishedAt'>[];
  turns: Pick<StatsTurnRow, 'usd' | 'finishedAt'>[];
  doneRuns: StatsDoneRow[];
  loops: Pick<StatsLoopRow, 'counter' | 'createdAt'>[];
}

export function shiftDay(day: string, by: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);
}

/** The local hour of an ISO time, `YYYY-MM-DDTHH`. */
export function localHour(iso: string | number, tzOffset: number): string {
  const ms = typeof iso === 'number' ? iso : Date.parse(iso);
  return new Date(ms - tzOffset * MINUTE_MS).toISOString().slice(0, 13);
}

function bucketKeys(from: string, to: string, unit: BucketUnit): string[] {
  const keys: string[] = [];
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    keys.push(
      ...(unit === 'day' ? [day] : Array.from({ length: 24 }, (_, hour) => `${day}T${String(hour).padStart(2, '0')}`)),
    );
  }
  return keys;
}

/** The buckets of the local days `from` to `to`, by hour or by day, with what the rule counts in each. */
export function bucketsOf(
  rows: CountedRows,
  range: { from: string; to: string; tzOffset: number; unit: BucketUnit },
): CountBucket[] {
  const buckets = new Map<string, CountBucket>(
    bucketKeys(range.from, range.to, range.unit).map((key) => [key, { key, usd: 0, returns: 0, merged: 0 }]),
  );
  const keyOf = range.unit === 'day' ? localDay : localHour;
  const add = (at: string, part: Partial<Counted>): void => {
    const bucket = buckets.get(keyOf(at, range.tzOffset));
    if (bucket) {
      bucket.usd += part.usd ?? 0;
      bucket.returns += part.returns ?? 0;
      bucket.merged += part.merged ?? 0;
    }
  };
  for (const record of [...rows.steps, ...rows.turns]) add(record.finishedAt, { usd: record.usd });
  for (const run of rows.doneRuns) {
    if (endedBy(run) === 'merged') add(run.doneAt as string, { merged: 1 });
  }
  for (const loop of rows.loops.filter(isReturn)) add(loop.createdAt, { returns: 1 });
  return [...buckets.values()];
}

/**
 * The buckets of the local days `from` to `to`, by hour or by day, from kept quarter rows: each bucket adds the spend, the
 * merges and the returns of the rows whose local key it is. A row outside the days is left out, as a record is by `bucketsOf`.
 */
export function keptBucketsOf(
  quarters: Pick<QuarterRow, 'key' | 'usd' | 'merged' | 'returns'>[],
  range: { from: string; to: string; unit: BucketUnit },
): CountBucket[] {
  const buckets = new Map<string, CountBucket>(
    bucketKeys(range.from, range.to, range.unit).map((key) => [key, { key, usd: 0, returns: 0, merged: 0 }]),
  );
  for (const row of quarters) {
    const bucket = buckets.get(row.key);
    if (bucket) {
      bucket.usd += row.usd;
      bucket.merged += row.merged;
      bucket.returns += Object.values(row.returns).reduce((sum, count) => sum + count, 0);
    }
  }
  return [...buckets.values()];
}

/** A range's totals: the sum of its buckets. */
export function totalOf(buckets: Counted[]): Counted {
  return buckets.reduce(
    (sum, bucket) => ({
      usd: sum.usd + bucket.usd,
      returns: sum.returns + bucket.returns,
      merged: sum.merged + bucket.merged,
    }),
    { usd: 0, returns: 0, merged: 0 },
  );
}
