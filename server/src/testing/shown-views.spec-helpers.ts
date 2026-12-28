import type { StatsView } from '../contract/views/stats';
import type { OverviewView } from '../contract/views/overview/period';
import type { RunSummary } from '../contract/views/run-summary';
import type { RunsPage } from '../contract/views/run-list';
import type { RouteReads } from './route-reads.spec-helpers';

/** The time zone offset every page of the recorded scenario asks with. */
export const TZ = 0;

/** What the Overview shows after a reload. */
export function shownOverview(reads: RouteReads): Promise<OverviewView> {
  return reads.json<OverviewView>(`/overview?tz=${TZ}`);
}

/** The Stats page after a reload: the figures of every run, and the top-level active runs its glance lists, no subtask rows. */
export interface ShownStats {
  stats: StatsView;
  activeRuns: RunSummary[];
}

export async function shownStats(reads: RouteReads): Promise<ShownStats> {
  const [stats, activeRuns] = await Promise.all([
    reads.json<StatsView>(`/stats?days=0&tz=${TZ}`),
    reads.json<RunsPage>('/runs?part=active&q=').then((page) => page.runs),
  ]);
  return { stats, activeRuns };
}
