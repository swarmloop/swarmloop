import type { RunSummary } from '@contract/api';
import { dayLabel } from '../../lib/format/format';

/**
 * The top-level runs under day headers by the time of each run (last change by default), newest day first, the
 * incoming order kept inside a day. The time of a run names both its day and the order of the days.
 */
export function byDay(
  tops: RunSummary[],
  now: number,
  timeOf: (run: RunSummary) => string = (run) => run.updatedAt,
): { label: string; runs: RunSummary[] }[] {
  const days = new Map<string, { label: string; latest: string; runs: RunSummary[] }>();
  for (const run of tops) {
    const time = timeOf(run);
    const label = dayLabel(time, new Date(now));
    const day = days.get(label) ?? { label, latest: time, runs: [] };
    day.runs.push(run);
    day.latest = day.latest > time ? day.latest : time;
    days.set(label, day);
  }
  return [...days.values()]
    .sort((a, b) => (a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : 0))
    .map(({ label, runs }) => ({ label, runs }));
}
