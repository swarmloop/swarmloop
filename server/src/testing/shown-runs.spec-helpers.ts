import type { FlowView } from '../contract/api';
import type { RunSummary } from '../contract/views/run-summary';
import type { Part, RunsPage } from '../contract/views/run-list';
import type { RouteReads } from './route-reads.spec-helpers';

/** The rows of the part's groups, each epic followed by the subtask rows the list reads when the epic opens. */
export async function shownRuns(reads: RouteReads, part: Part): Promise<RunSummary[]> {
  const tops = (await reads.json<RunsPage>(`/runs?part=${part}&q=`)).runs;
  const groups = await Promise.all(
    tops.map(async (top) => {
      const isEpic = Object.keys(top.taskCounts ?? {}).length > 0;
      const subtasks = isEpic ? (await reads.json<RunsPage>(`/runs?part=all&q=&parent=${top.key}`)).runs : [];
      return [top, ...subtasks];
    }),
  );
  return groups.flat();
}

/** What a run's page shows after a reload. */
export function shownRunPage(reads: RouteReads, key: string): Promise<FlowView> {
  return reads.json<FlowView>(`/runs/${key}`);
}
