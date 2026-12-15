import type { FlowView } from '../contract/api';
import type { RunSummary } from '../contract/views/run-summary';
import type { Part, RunsPage } from '../contract/views/run-list';
import type { RouteReads } from './route-reads.spec-helpers';

/** What the run list shows of a part after a reload. */
export async function shownRuns(reads: RouteReads, part: Part): Promise<RunSummary[]> {
  return (await reads.json<RunsPage>(`/runs?part=${part}&q=`)).runs;
}

/** What a run's page shows after a reload. */
export function shownRunPage(reads: RouteReads, key: string): Promise<FlowView> {
  return reads.json<FlowView>(`/runs/${key}`);
}
