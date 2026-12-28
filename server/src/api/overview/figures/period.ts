import { localDay } from '../../../core/runtime/local-day';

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
  const to = localDay(now, tzOffset);
  const firstDays = [first.firstRunAt, first.plannerAt]
    .filter((at): at is string => at !== null)
    .map((at) => localDay(at, tzOffset));
  return { from: [to, ...firstDays].sort()[0], to, tzOffset, unit: 'day' };
}
