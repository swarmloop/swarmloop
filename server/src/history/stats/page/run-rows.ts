import { PROMPT_FOR_TITLE } from '../../documents/title-marks';
import { EPIC_MS } from '../../kept-figures/units/unit-sql';
import { plannedRunSql, skippedRunSql } from '../../run-state';
import { not } from '../range-medians';

/** The columns a list of runs is sorted by: each one is an indexed expression of the top-level runs. */
export type RunSort = 'cost' | 'sent-back' | 'edits-through-the-shell' | 'time' | 'started';

/** What a list of runs is of: the tasks (parts included, skipped left out) or the epics; without it, every counted run. */
type RunRowsUnit = 'tasks' | 'epics';

export interface RunRowsInput {
  /** The window `[fromUtc, toUtc)` the page shows. */
  fromUtc: string;
  toUtc: string;
  /** The viewer's offset in minutes behind UTC, which a bucket's day or hour is taken in. */
  tzOffset: number;
  sort: RunSort;
  order: 'asc' | 'desc';
  /** Every row when true, else the first ten. */
  all: boolean;
  unit?: RunRowsUnit;
  /** A local day (`YYYY-MM-DD`) or hour (`HH`) of the window: only the units that started then are listed. */
  bucket?: { key: string; unit: 'day' | 'hour' };
}

type RunRowKind = 'run' | 'epic' | 'task';

/** One row of a list: a run, an epic or a task, with the title columns and the figures its sort reads. */
interface RunRow {
  id: number;
  key: string;
  title: string | null;
  prompt: string | null;
  kind: RunRowKind;
  status: string;
  usd: number;
  returns: number;
  shellEdits: number;
  ms: number;
  createdAt: string;
}

export interface StatsRunRows {
  /** Every row the filter has, however many the list shows. */
  total: number;
  rows: RunRow[];
}

/** One record the statement returns: a row of the list, with the count of its filter. */
export interface RunRowRecord extends Omit<RunRow, 'title' | 'prompt'> {
  total: number;
  title: string | null;
  prompt: string | null;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The window a list reads: the page's window, or the local day or hour of a picked bucket. */
export function windowOfRunRows(input: RunRowsInput): { fromUtc: string; toUtc: string } {
  if (!input.bucket) return { fromUtc: input.fromUtc, toUtc: input.toUtc };
  const { key, unit } = input.bucket;
  const start =
    unit === 'day'
      ? Date.parse(`${key}T00:00:00.000Z`) + input.tzOffset * MINUTE_MS
      : Date.parse(input.fromUtc) + Number(key) * HOUR_MS;
  const end = start + (unit === 'day' ? DAY_MS : HOUR_MS);
  return { fromUtc: new Date(start).toISOString(), toUtc: new Date(end).toISOString() };
}

/** The column each sort orders by; a fixed map, so no input is ever part of the SQL text. */
const SORT_COLUMN: Record<RunSort, string> = {
  cost: 'usd',
  'sent-back': 'returns',
  'edits-through-the-shell': 'shell_edits',
  time: 'ms',
  started: 'created_at',
};

const RANGE = 'r.created_at >= :fromUtc AND r.created_at < :toUtc';
const HAS_PARTS = 'EXISTS (SELECT 1 FROM runs k WHERE k.parent_run_id = r.id)';

/** The columns every list reads of a run, with a time of a unit: its span for an epic, else its active time. */
function columnsOf(time: string, kind: string): string {
  return `r.id, r.key, r.created_at, r.status, r.spent_usd + r.subtasks_usd AS usd,
    r.returns + r.subtasks_returns AS returns, r.shell_edits + r.subtasks_shell_edits AS shell_edits,
    ${time} AS ms, ${kind} AS kind`;
}

/** The units of a list, one row for each: the counted runs, the epics or the tasks, by the unit asked for. */
function unitsSql(unit: RunRowsUnit | undefined): string {
  const counted = `r.parent_run_id IS NULL AND ${RANGE} AND ${not(plannedRunSql('r'))}`;
  if (unit === 'epics') {
    return `SELECT ${columnsOf(EPIC_MS, "'epic'")} FROM runs r WHERE ${counted} AND ${HAS_PARTS}`;
  }
  if (unit === 'tasks') {
    return `SELECT ${columnsOf('r.active_ms + r.subtasks_active_ms', "'task'")} FROM runs r
      WHERE ${counted} AND NOT ${HAS_PARTS} AND ${not(skippedRunSql('r'))}
      UNION ALL
      SELECT ${columnsOf('r.active_ms + r.subtasks_active_ms', "'task'")} FROM runs r JOIN runs top ON top.id = r.parent_run_id
      WHERE r.parent_run_id IS NOT NULL AND ${RANGE} AND ${not(plannedRunSql('top'))} AND ${not(skippedRunSql('r'))}`;
  }
  return `SELECT ${columnsOf('r.active_ms + r.subtasks_active_ms', `CASE WHEN ${HAS_PARTS} THEN 'epic' ELSE 'run' END`)}
    FROM runs r WHERE ${counted}`;
}

/**
 * The one statement of a list: the units of the window, ordered by the sort's indexed expression in the chosen direction
 * with the id as the tie-break, the first ten or all of them, and the count of every unit with the same filter. Each row
 * reads its title and prompt head only once it is among the rows it returns.
 */
export function runRowsSql(input: Pick<RunRowsInput, 'sort' | 'order' | 'all' | 'unit'>): string {
  const direction = input.order === 'asc' ? 'ASC' : 'DESC';
  const column = SORT_COLUMN[input.sort];
  const limit = input.all ? '' : 'LIMIT 10';
  return `WITH listed AS NOT MATERIALIZED (${unitsSql(input.unit)})
    SELECT CAST((SELECT COUNT(*) FROM listed) AS integer) AS total, l.id, l.key, run.title, ${PROMPT_FOR_TITLE} AS prompt, l.kind,
      l.status, l.usd, l.returns, l.shell_edits AS "shellEdits", l.ms, l.created_at AS "createdAt"
    FROM listed l JOIN runs run ON run.id = l.id
    ORDER BY l.${column} ${direction}, l.id ${direction} ${limit}`;
}

/** The record of a row as a list shows it. */
function rowOf(record: RunRowRecord): RunRow {
  return {
    id: record.id,
    key: record.key,
    title: record.title,
    prompt: record.prompt,
    kind: record.kind,
    status: record.status,
    usd: record.usd,
    returns: record.returns,
    shellEdits: record.shellEdits,
    ms: record.ms,
    createdAt: record.createdAt,
  };
}

/** The list of the rows the statement returned; no row means nothing is counted, so the total is 0. */
export function parseRunRows(found: RunRowRecord[]): StatsRunRows {
  return { total: found[0]?.total ?? 0, rows: found.map(rowOf) };
}
