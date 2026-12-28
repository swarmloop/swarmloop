import type { StatsPage, StatsRangeWord, StatsRows, StatsRowsQuery } from '@contract/views/stats';
import { STATS_PAGE_1_DAY, STATS_PAGE_30_DAYS } from './stats-page-fixtures';
import { PERIOD_30_DAYS_ROWS } from './stats-page-rows';

type Row = StatsRows['rows'][number];

/** Four more rows of the period's shape, so All runs and the sorts have more than the ten the first answer shows. */
const MORE_ROWS: Row[] = PERIOD_30_DAYS_ROWS.rows.slice(0, 4).map((row, index) => ({
  ...row,
  key: `${row.key}-more`,
  title: `${row.title} (${index + 2})`,
  usd: row.usd / (index + 2),
  returns: Math.max(0, row.returns - index - 1),
  createdAt: `2026-12-2${(index % 3) + 4}T1${index}:00:00.000Z`,
}));

/** Every row of the 30-day period in the fixture: the first ten of the picture and the more above. */
const PERIOD_ROWS: Row[] = [...PERIOD_30_DAYS_ROWS.rows, ...MORE_ROWS];

/** The page of a range: the 1-day picture for `1d`, else the 30-day one with its range set; All time has no comparison. */
export function statsPageOf(range: StatsRangeWord): StatsPage {
  if (range === '1d') return STATS_PAGE_1_DAY;
  return { ...STATS_PAGE_30_DAYS, range, compared: range !== 'all' };
}

/** The value a row is sorted by, for each sort of All runs. */
const SORT_VALUE: Record<StatsRowsQuery['sort'], (row: Row) => number> = {
  cost: (row) => row.usd,
  'sent-back': (row) => row.returns,
  'edits-through-the-shell': (row) => row.shellEdits,
  time: (row) => row.ms,
  started: (row) => Date.parse(row.createdAt),
};

/** The day `YYYY-MM-DD` or the hour `HH` a row started on, for a picked bucket. */
function inBucket(row: Row, bucket: string): boolean {
  return bucket.length === 2 ? row.createdAt.slice(11, 13) === bucket : row.createdAt.slice(0, 10) === bucket;
}

/**
 * A page of All runs as the server answers it for a query: the rows of the picked day or hour (the tasks or the epics of
 * it, when a unit is named), else every row of the period; sorted and ordered as asked; the first ten unless all is asked.
 */
export function statsRowsAnswer(query: URLSearchParams): StatsRows {
  const sort = (query.get('sort') ?? 'cost') as StatsRowsQuery['sort'];
  const direction = query.get('order') === 'asc' ? 1 : -1;
  const unit = query.get('unit');
  const bucket = query.get('bucket');
  const picked = PERIOD_ROWS.filter(
    (row) =>
      (bucket === null || inBucket(row, bucket)) && (unit === null || (unit === 'epics') === (row.kind === 'epic')),
  );
  const value = SORT_VALUE[sort];
  const sorted = [...picked].sort((a, b) => (value(a) - value(b)) * direction);
  const shown = query.get('all') === 'true' ? sorted : sorted.slice(0, 10);
  return { total: bucket === null ? PERIOD_30_DAYS_ROWS.total : picked.length, rows: shown };
}
