import { rangeDays } from '../../stats/stats';

/** What bounds the days of the figures: when the first run was created and the first quarter that holds a backlog planner turn. */
export interface FirstTimes {
  firstRunAt: string | null;
  plannerAt: string | null;
}

/** The buckets the figures count in: the local days `from` to `to`, by day. */
interface CountWindow {
  from: string;
  to: string;
  tzOffset: number;
  unit: 'day';
}

/**
 * The days every figure counts: from the first run or the earliest planner turn, whichever came first, to today. Planning
 * often comes before the first run, so no spend is left out.
 */
export function allTimeWindow(first: FirstTimes, now: number, tzOffset: number): CountWindow {
  return { ...rangeDays(now, { days: 0, tzOffset }, first), tzOffset, unit: 'day' };
}
