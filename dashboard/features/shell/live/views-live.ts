import type { StatsView } from '@contract/api';
import type { LiveStats, ViewPart } from '@contract/views/live';
import { applyViewPart } from '@contract/views/live-parts';
import type { OverviewRange, OverviewView } from '@contract/views/overview/period';

/** What the Overview and Stats of the store hold. */
interface ViewsState {
  /** The Overview for the range and time zone last asked for, applied from the `overview` parts; null until the whole view. */
  overview: OverviewView | null;
  /** The Stats report for the days last asked for, applied from the `stats` parts; null until the whole view. */
  stats: StatsView | null;
  /** Why the server could not work the Stats report out; null while it can. */
  statsFailed: string | null;
}

/** The patch for an `overview` part. */
export function onOverview(
  state: ViewsState,
  entry: { range: OverviewRange; part: ViewPart<OverviewView> },
): Pick<ViewsState, 'overview'> {
  return { overview: applyViewPart(state.overview, entry.part) };
}

/** The patch for a `stats` message: a part is applied and clears an earlier failure; a failure keeps the report held. */
export function onStats(state: ViewsState, entry: LiveStats): Pick<ViewsState, 'stats' | 'statsFailed'> {
  if ('failed' in entry) {
    return { stats: state.stats, statsFailed: entry.failed };
  }
  return { stats: applyViewPart(state.stats, entry.part), statsFailed: null };
}
