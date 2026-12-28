import type { StatsDay, StatsTotals } from '../../contract/api';
import type { StatsStallRow } from '../../history/stats/stats.repository';
import { localDay } from '../../core/runtime/local-day';

/** Adds each server stall to the local day it started: its count by kind and its time. Gives the totals of the stalls put on the days. */
export function stallsOf(
  stalls: StatsStallRow[],
  days: Map<string, StatsDay>,
  tzOffset: number,
): StatsTotals['stalls'] {
  const totals: StatsTotals['stalls'] = { count: 0, stalledMs: 0, byKind: { 'server-blocked': 0, 'host-paused': 0 } };
  for (const stall of stalls) {
    const day = days.get(localDay(stall.startedAt, tzOffset));
    if (day) {
      day.stalls[stall.kind] += 1;
      day.stalledMs += stall.durationMs;
      totals.count += 1;
      totals.stalledMs += stall.durationMs;
      totals.byKind[stall.kind] += 1;
    }
  }
  return totals;
}
