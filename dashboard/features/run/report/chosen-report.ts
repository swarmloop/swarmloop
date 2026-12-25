import type { RunReportView } from '@contract/documents/run-files';
import type { ReportAt } from '../../../lib/view-paths';

/** The report a path names: the newest one for `newest`, the check's own for its place; none for a malformed path or a report the run does not hold. */
export function chosenReport(
  reports: readonly RunReportView[],
  named: ReportAt | 'newest' | null,
): RunReportView | null {
  if (named === null) return null;
  if (named === 'newest') return reports[0] ?? null;
  return (
    reports.find(
      (report) => report.attempt === named.attempt && report.repo === named.repo && report.index === named.index,
    ) ?? null
  );
}
