import type { QuarterRow } from '../../history/kept-figures/figure-reads';
import { MINUTE_MS } from '../../core/runtime/local-day';

/**
 * The one counting rule of the statistics. Each kept figure counts once, at one instant, in the viewer's local hour or
 * day: a step's spend when the step finished, a backlog planner turn's when its last launch ended. A range's totals are
 * the sum of its buckets.
 */

const DAY_MS = 24 * 60 * MINUTE_MS;

/** The widest time-zone offset a viewer's clock can have, in minutes. */
export const MAX_TZ_OFFSET = 14 * 60;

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

/** One bucket of a range: its local day or hour, and the dollars spent in it. */
interface CountBucket {
  /** The local day `YYYY-MM-DD`, or the local hour `YYYY-MM-DDTHH`. */
  key: string;
  usd: number;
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

/**
 * The buckets of the local days `from` to `to`, by hour or by day, from kept quarter rows: each bucket adds the spend of
 * the rows whose local key it is. A row outside the days is left out.
 */
export function keptBucketsOf(
  quarters: Pick<QuarterRow, 'key' | 'usd'>[],
  range: { from: string; to: string; unit: BucketUnit },
): CountBucket[] {
  const buckets = new Map<string, CountBucket>(
    bucketKeys(range.from, range.to, range.unit).map((key) => [key, { key, usd: 0 }]),
  );
  for (const row of quarters) {
    const bucket = buckets.get(row.key);
    if (bucket) {
      bucket.usd += row.usd;
    }
  }
  return [...buckets.values()];
}

/** A range's totals: the dollars of the sum of its buckets. */
export function totalOf(buckets: Pick<CountBucket, 'usd'>[]): { usd: number } {
  return { usd: buckets.reduce((sum, bucket) => sum + bucket.usd, 0) };
}
