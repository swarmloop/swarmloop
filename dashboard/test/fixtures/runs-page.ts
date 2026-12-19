import type { RunSummary } from '@contract/api';
import { filterRuns, isRunOutcomeFilter, nested, parseEnded, parsePart } from '@contract/views/run-list';
import type { RunsPage, RunsQuery } from '@contract/views/run-list';

const PAGE_SIZE = 20;

/** The query a `GET /runs` URL asks; a filter it cannot read is left out, as the server's fallback does for the part. */
export function queryOf(search: URLSearchParams): Omit<RunsQuery, 'q'> & { q?: string } {
  const outcome = search.get('outcome') ?? '';
  return {
    part: parsePart(search.get('part')),
    q: search.get('q') ?? undefined,
    cursor: search.get('cursor') ?? undefined,
    backlog: search.get('backlog') || undefined,
    outcome: isRunOutcomeFilter(outcome) ? outcome : undefined,
    ended: parseEnded(search.get('ended') ?? '') ?? undefined,
    parent: search.get('parent') ?? undefined,
  };
}

/** What the server answers for a query: `done` and `all` come 20 top-level runs a page, and the filters narrow rows and counts. */
export function runsPage(rows: RunSummary[], query: Omit<RunsQuery, 'q'> & { q?: string }): RunsPage {
  if (query.parent !== undefined) {
    const subtasks = rows.filter((row) => row.parentKey === query.parent);
    return {
      runs: subtasks,
      counts: filterRuns(rows, '', 'all', {}).counts,
      otherMatches: 0,
      next: null,
      previous: null,
    };
  }
  const filters = { backlog: query.backlog, outcome: query.outcome, ended: query.ended };
  const { visible, otherMatches } = filterRuns(rows, query.q ?? '', query.part, filters);
  const { counts } = filterRuns(rows, '', 'all', filters);
  if (query.part === 'active' || query.part === 'needs-you') {
    return { runs: visible, counts, otherMatches, next: null, previous: null };
  }
  const { tops, children } = nested(visible);
  const from = query.cursor === undefined ? 0 : Number(query.cursor);
  const page = tops.slice(from, from + PAGE_SIZE);
  const more = from + PAGE_SIZE < tops.length;
  return {
    runs: page.flatMap((top) => [top, ...(children.get(top.key) ?? [])]),
    counts,
    otherMatches,
    next: more ? String(from + PAGE_SIZE) : null,
    previous: from > 0 ? String(Math.max(0, from - PAGE_SIZE)) : null,
  };
}

/** A fake `listRuns` that answers from the given rows like the server would. */
export function listRunsFrom(rows: RunSummary[]): (query: RunsQuery) => Promise<RunsPage> {
  return (query) => Promise.resolve(runsPage(rows, query));
}

/** The whole `runs` message the server sends for a query: its rows as a list part and the rest of its page as a view part. */
export function runsMessage(
  rows: RunSummary[],
  query: Omit<RunsQuery, 'q'> & { q?: string } = { part: 'active' },
): { query: RunsQuery; rows: { items: RunSummary[] }; page: { view: Omit<RunsPage, 'runs'> } } {
  const { runs, ...page } = runsPage(rows, query);
  return { query: { ...query, q: query.q ?? '' }, rows: { items: runs }, page: { view: page } };
}
