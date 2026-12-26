import type { ChecksTuning } from '../../../contract/views/stats';
import type { ChecksPeriodRows } from '../../../history/checks-figures/period-reads';
import { viewTitle } from '../../run-view/run-title';
import { DAY_MS, mediansOf } from './periods';

/**
 * Each merged tuning with the medians of the runs that finished in the 24 hours before it and after it, and how many
 * finished after it, newest first as read.
 */
export function tuningsOf({ tunings, windowRuns }: Pick<ChecksPeriodRows, 'tunings' | 'windowRuns'>): ChecksTuning[] {
  const finished = windowRuns.map((run) => ({ ...run, at: Date.parse(run.doneAt) }));
  return tunings.map(({ key, title, doneAt }) => {
    const merged = Date.parse(doneAt);
    const before = finished.filter(({ at }) => at >= merged - DAY_MS && at < merged);
    const after = finished.filter(({ at }) => at > merged && at <= merged + DAY_MS);
    return {
      key,
      title: viewTitle({ key, title, briefHead: null }, null),
      mergedAt: new Date(merged).toISOString(),
      before: mediansOf(before),
      after: mediansOf(after),
      runsAfter: after.length,
    };
  });
}
