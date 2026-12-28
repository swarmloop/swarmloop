import type { ChecksDay } from '../../../contract/views/stats';
import type { PeriodRun } from '../../../history/checks-figures/period-reads';
import { localDay } from '../../../core/runtime/local-day';
import { DAY_MS, mediansOf } from './periods';

const DAYS = 7;

/** The last 7 local days of the viewer's time zone, oldest first and today last, with the medians of the runs that finished on each. */
export function daysOf(runs: readonly PeriodRun[], now: number, tz: number): ChecksDay[] {
  return Array.from({ length: DAYS }, (_, back) => {
    const day = localDay(now - (DAYS - 1 - back) * DAY_MS, tz);
    return { day, ...mediansOf(runs.filter((run) => localDay(run.doneAt, tz) === day)) };
  });
}
