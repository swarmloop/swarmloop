import type { StatsView } from '../contract/views/stats';
import type { OverviewRange, OverviewView } from '../contract/views/overview/period';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { RunSummary } from '../contract/views/run-summary';
import type { RunsPage } from '../contract/views/run-list';
import type { RouteReads } from './route-reads.spec-helpers';
import { shownRunPage } from './shown-runs.spec-helpers';

/** The time zone offset every page of the recorded scenario asks with. */
export const TZ = 0;

/** What the Overview shows of a range after a reload. */
export function shownOverview(reads: RouteReads, range: OverviewRange): Promise<OverviewView> {
  return reads.json<OverviewView>(`/overview?range=${range}&tz=${TZ}`);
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

/** Done lately after a reload: its items, and the first merge request link of each run's item, read from its run page. */
export interface ShownDone {
  items: DoneLatelyItem[];
  firstMergeRequests: Record<string, string | null>;
}

/** The link of the first merge request of an item's run page; none for a milestone line, which has no run page. */
async function firstMergeRequest(reads: RouteReads, item: DoneLatelyItem): Promise<string | null> {
  return item.milestone ? null : ((await shownRunPage(reads, item.key)).mergeRequests[0]?.url ?? null);
}

export async function shownDone(reads: RouteReads): Promise<ShownDone> {
  const items = await reads.json<DoneLatelyItem[]>('/overview/done');
  const firstMergeRequests: ShownDone['firstMergeRequests'] = {};
  for (const item of items) firstMergeRequests[item.key] = await firstMergeRequest(reads, item);
  return { items, firstMergeRequests };
}
