import type { StatsRangeWord, StatsRows, StatsRowsQuery } from '../../../contract/views/stats';
import { localDay, MINUTE_MS } from '../../../core/runtime/local-day';
import type { PeriodWindow } from '../../../history/stats/page/period-figures';
import type { RunRowsInput, StatsRunRows } from '../../../history/stats/page/run-rows';
import { viewTitle } from '../../run-view/run-title';
import { shiftDay } from '../counting';

/** The windows of a period: the current one, the one before (none for all time), and its first and last local day. */
export interface PeriodWindows {
  current: PeriodWindow;
  previous: PeriodWindow | null;
  /** The first local day of the period; null for all time, whose first day comes from the first run. */
  from: string | null;
  /** The last local day of the period, today. */
  to: string;
}

/** The start of all time: every run is after it. */
const ALL_TIME_START = '1970-01-01T00:00:00.000Z';

/** The UTC instant of the local midnight of a day, `tz` minutes behind UTC (IST is -330). */
function midnightOf(day: string, tz: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + tz * MINUTE_MS).toISOString();
}

/**
 * The windows of a range for a viewer `tz` minutes behind UTC at `now`. `1d` is today from its local midnight, by hour, and
 * its period before is the whole of yesterday. `7d` and `30d` are the local days ending today, by day, and their period
 * before is the same number of days just before. `all` starts at the beginning of time, by day, and has no period before.
 */
export function periodWindows(range: StatsRangeWord, tz: number, now: number): PeriodWindows {
  const today = localDay(now, tz);
  const toUtc = midnightOf(shiftDay(today, 1), tz);
  if (range === 'all') {
    return {
      current: { fromUtc: ALL_TIME_START, toUtc, tzOffset: tz, unit: 'day' },
      previous: null,
      from: null,
      to: today,
    };
  }
  if (range === '1d') {
    const yesterday = shiftDay(today, -1);
    return {
      current: { fromUtc: midnightOf(today, tz), toUtc, tzOffset: tz, unit: 'hour' },
      previous: { fromUtc: midnightOf(yesterday, tz), toUtc: midnightOf(today, tz), tzOffset: tz, unit: 'hour' },
      from: today,
      to: today,
    };
  }
  const days = range === '7d' ? 7 : 30;
  const from = shiftDay(today, 1 - days);
  return {
    current: { fromUtc: midnightOf(from, tz), toUtc, tzOffset: tz, unit: 'day' },
    previous: {
      fromUtc: midnightOf(shiftDay(from, -days), tz),
      toUtc: midnightOf(from, tz),
      tzOffset: tz,
      unit: 'day',
    },
    from,
    to: today,
  };
}

/** The input of a page of All runs: the query's window and sort, and the local day or hour a picked bucket names. */
export function runRowsInputOf(query: StatsRowsQuery, now: number): RunRowsInput {
  const { current } = periodWindows(query.range, query.tz, now);
  return {
    fromUtc: current.fromUtc,
    toUtc: current.toUtc,
    tzOffset: query.tz,
    sort: query.sort,
    order: query.order,
    all: query.all,
    unit: query.unit,
    ...(query.bucket === undefined
      ? {}
      : { bucket: { key: query.bucket, unit: query.range === '1d' ? ('hour' as const) : ('day' as const) } }),
  };
}

/** The rows a page shows, with each title as the run list titles it: its stored title, else its requirements, else its prompt. */
export function statsRowsOf(found: StatsRunRows, requirements: Map<number, string>): StatsRows {
  return {
    total: found.total,
    rows: found.rows.map((row) => ({
      key: row.key,
      title: viewTitle({ key: row.key, title: row.title, briefHead: row.prompt }, requirements.get(row.id) ?? null),
      kind: row.kind,
      status: row.status,
      usd: row.usd,
      returns: row.returns,
      shellEdits: row.shellEdits,
      ms: row.ms,
      createdAt: row.createdAt,
    })),
  };
}
