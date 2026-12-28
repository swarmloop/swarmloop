import {
  BUCKETS_SQL,
  CAME_BACK_SQL,
  dearestSql,
  RUNS_SQL,
  SPEND_SQL,
  STALLS_SQL,
  unitsSql,
  WINDOW_CTES,
} from './period-sql';

/** The window of a period: `[fromUtc, toUtc)`, the viewer's offset in minutes behind UTC, and the bucket unit. */
export interface PeriodWindow {
  fromUtc: string;
  toUtc: string;
  tzOffset: number;
  unit: 'hour' | 'day';
}

/** The text a bucket's key has for each unit: the local day, or the local hour of the day. */
export const BUCKET_FORMAT: Record<PeriodWindow['unit'], string> = { day: 'YYYY-MM-DD', hour: 'HH24' };

interface UnitFigures {
  finished: number;
  active: number;
  failed: number;
  averageUsd: number | null;
  medianUsd: number | null;
  medianMs: number | null;
  back: number;
  medianReturns: number | null;
  firstTry: number;
}

interface RunFigures {
  total: number;
  done: number;
  active: number;
  failed: number;
  merged: number;
  medianMs: number | null;
}

/** The figures of one bucket: the done tasks and epics that started in it, and the medians and share of its done tasks. */
interface BucketFigures {
  key: string;
  tasksDone: number;
  epicsDone: number;
  taskMedianUsd: number | null;
  taskMedianMs: number | null;
  firstTryShare: number | null;
}

/** The dearest epic or run of a window: its title and prompt head are read for it alone. */
interface DearestUnit {
  id: number;
  key: string;
  title: string | null;
  prompt: string | null;
  usd: number;
  tasks: number;
  ms: number;
  returns: number;
}

/** The spend of a window in dollars, planner turns included, and its server stalls. */
export interface PeriodTotals {
  usd: number;
  stalls: number;
}

export interface PeriodFigures {
  tasks: UnitFigures;
  epics: UnitFigures;
  runs: RunFigures;
  buckets: BucketFigures[];
  /** Counted runs by their returns: none, once, twice, three times, four or more. */
  cameBack: number[];
  /** The totals of the window when the statement was asked for them, else null: a comparison reads them for the period before alone. */
  totals: PeriodTotals | null;
  dearestEpic: DearestUnit | null;
  dearestRun: DearestUnit | null;
}

/** The one row the statement returns: every figure of the window as one JSON document. */
export interface PeriodFiguresRow {
  figures: PeriodFigures;
}

/**
 * The one statement of a window: every total, bucket and dearest unit, each read by the index of its rows. The spend and the
 * stalls are summed only when `totals` is set, since the current period's come from its quarter rows and its stall rows.
 */
export function periodFiguresSql(totals: boolean): string {
  const totalsSql = totals ? `jsonb_build_object('usd', ${SPEND_SQL}, 'stalls', ${STALLS_SQL})` : 'NULL::jsonb';
  return `WITH ${WINDOW_CTES}
    SELECT jsonb_build_object(
      'tasks', ${unitsSql('task')},
      'epics', ${unitsSql('epic')},
      'runs', ${RUNS_SQL},
      'buckets', ${BUCKETS_SQL},
      'cameBack', ${CAME_BACK_SQL},
      'totals', ${totalsSql},
      'dearestEpic', ${dearestSql(true)},
      'dearestRun', ${dearestSql(false)}
    ) AS figures`;
}

/** The figures of the statement's row. The aggregates always return a row, so an empty window gives zeros and nulls. */
export function parsePeriodFigures(found: PeriodFiguresRow[]): PeriodFigures {
  return found[0].figures;
}
