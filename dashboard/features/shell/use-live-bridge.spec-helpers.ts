import { runsPage } from '../../test/fixtures/runs-page';
import type { RunSummary } from '@contract/api';
import type { RunsQuery } from '@contract/views/run-list';

export const ACTIVE: RunsQuery = { part: 'active', q: '' };

/** The whole `runs` message of a query: its rows as a list part and the rest of its page as a view part. */
export function wholeRuns(rows: RunSummary[], query: RunsQuery = ACTIVE, rest: object = {}) {
  const { runs, ...page } = runsPage(rows, { part: query.part });
  return { query, rows: { items: runs }, page: { view: { ...page, ...rest } } };
}
