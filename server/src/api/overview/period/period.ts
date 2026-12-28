import type { OverviewBucket, OverviewPeriod, OverviewRange } from '../../../contract/api';
import { totalOf, type keptBucketsOf } from '../../stats/counting';
import { rangeDays } from '../../stats/stats';
import { localDay, MINUTE_MS } from '../../../core/runtime/local-day';

/** How many local days back each range reaches, today included; 0 is every day since the first run. */
export const RANGE_DAYS: Record<OverviewRange, number> = { day: 1, week: 7, '30d': 30, all: 0 };

const HOUR_LABEL_EVERY = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The buckets a range counts in: the local days `from` to `to`, by hour for `day` and by day otherwise. */
export interface CountWindow {
  from: string;
  to: string;
  tzOffset: number;
  unit: 'hour' | 'day';
}

/** What bounds the days of a range: when the first run was created and the first quarter that holds a backlog planner turn. */
export interface FirstTimes {
  firstRunAt: string | null;
  plannerAt: string | null;
}

/**
 * The days a range counts. The days start no earlier than the first run or the earliest planner turn, as GET /stats
 * starts them, so no spend is left out; `day` is always today's 24 hours.
 */
export function windowOf(rows: FirstTimes, range: OverviewRange, now: number, tzOffset: number): CountWindow {
  const to = localDay(now, tzOffset);
  if (range === 'day') return { from: to, to, tzOffset, unit: 'hour' };
  return { ...rangeDays(now, { days: RANGE_DAYS[range], tzOffset }, rows), tzOffset, unit: 'day' };
}

/** The instant a local hour (`YYYY-MM-DDTHH`) or day (`YYYY-MM-DD`) starts at. */
function startOf(key: string, tzOffset: number): number {
  const hour = key.length > 10 ? key.slice(11) : '00';
  return Date.parse(`${key.slice(0, 10)}T${hour}:00:00Z`) + tzOffset * MINUTE_MS;
}

/** What the chart writes under a bar: the hour every 3 hours, or the day as `21 Nov`. */
function labelOf(key: string): string {
  if (key.length > 10) {
    const hour = Number(key.slice(11));
    return hour % HOUR_LABEL_EVERY === 0 ? String(hour).padStart(2, '0') : '';
  }
  return `${Number(key.slice(8))} ${MONTHS[Number(key.slice(5, 7)) - 1]}`;
}

/** The period in one sentence and its chart, counted by the one rule: its totals are the sum of its buckets. */
export function periodOf(counted: ReturnType<typeof keptBucketsOf>, window: CountWindow, now: number): OverviewPeriod {
  const buckets: OverviewBucket[] = counted.map(({ key, usd, merged }) => {
    const start = startOf(key, window.tzOffset);
    return { start: new Date(start).toISOString(), label: labelOf(key), usd, merged, future: start > now };
  });
  const total = totalOf(counted);
  const top = Math.max(0, ...buckets.map((bucket) => bucket.usd));
  return {
    from: buckets[0].start,
    merged: total.merged,
    usd: total.usd,
    returns: total.returns,
    returnsPerTask: total.merged === 0 ? 0 : Math.round((total.returns / total.merged) * 100) / 100,
    buckets,
    busiest: top > 0 ? buckets.findIndex((bucket) => bucket.usd === top) : null,
  };
}
