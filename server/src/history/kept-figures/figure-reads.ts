import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Clock } from '../../core/clock';
import { rows } from '../database/raw-query';
import { plannedColumn, skippedRunSql } from '../run-state';
import {
  PLANNER_STEP,
  QUARTER_COUNTS,
  QUARTER_NUMBERS,
  snake,
  TOTAL_NUMBERS,
  type Counts,
  type QuarterSplit,
} from './figure-writes';
import { heldDaysOf, localDayOf, type HeldDays } from './held-days';
import { inRangeSql } from './units/unit-sql';

type NumberName = (typeof QUARTER_NUMBERS)[number];
type CountName = (typeof QUARTER_COUNTS)[number];

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A local range: days `from` to `to` (`YYYY-MM-DD`; no start or no end for none) of a viewer whose offset is `tzOffset` minutes, the sign of `localHour` (IST is -330). */
interface QuarterRange {
  from?: string;
  to?: string;
  tzOffset: number;
  unit: 'hour' | 'day';
  /** Only the rows of these backlogs; every row for none. */
  backlogIds?: readonly number[];
}

/** A quarter row with the viewer's local key of its start: `YYYY-MM-DD` for a day, `YYYY-MM-DDTHH` for an hour. */
export type QuarterRow = QuarterSplit &
  Record<(typeof QUARTER_NUMBERS)[number], number> &
  Record<(typeof QUARTER_COUNTS)[number], Counts> & { at: string; key: string };

/** The kept totals of one scope. */
export type TotalsRow = Record<(typeof TOTAL_NUMBERS)[number], number> & {
  scope: string;
  priciestEpicUsd: number;
  priciestEpicKey: string | null;
  /** The medians of a task and of an epic merged: their times, their spend in cents and the tasks inside an epic; kept for `all` only. */
  taskMedianMs: number | null;
  epicMedianMs: number | null;
  taskMedianCents: number | null;
  epicMedianCents: number | null;
  epicMedianTasks: number | null;
  /** What the units merged of a milestone come to and the shape of its runs; kept for `milestone:<id>` only. */
  epicMicro: number;
  epicMs: number;
  epicTimed: number;
  subtaskCount: number;
  subtaskMicro: number;
  subtaskMs: number;
  subtaskTimed: number;
  shapeEpics: number;
  shapeSubtasks: number;
  returns: Counts;
  kinds: Counts;
};

/** The epic that cost the most of all time, as the Overview names it. */
interface PriciestEpicRow {
  key: string;
  title: string;
  /** Its subtasks that were not skipped. */
  tasks: number;
  createdAt: string;
  doneAt: string | null;
  returns: number;
}

/** A run's own kept figures: one row per run. */
export interface RunFiguresRow {
  id: number;
  key: string;
  parentRunId: number | null;
  createdAt: string;
  doneAt: string | null;
  status: string;
  state: string | null;
  mergeOutcome: string | null;
  /** 1 for a planned run: a backlog task that has not started. */
  planned: number;
  title: string | null;
  /** The backlog and the milestone of the run's top-level run: a subtask is counted under its epic's. */
  backlogId: number | null;
  milestoneId: number | null;
  spentUsd: number;
  tokens: number;
  returns: number;
  activeMs: number;
  shellEdits: number;
  /** The agents the run's visits ran on, kept by the visit writer; the run's own agent is among them only when a visit ran on it. */
  runtimes: string[];
  requirementsMet: number | null;
  requirementsTotal: number | null;
  subtasksUsd: number;
  subtasksTokens: number;
  subtasksReturns: number;
  subtasksActiveMs: number;
}

const columns = (names: readonly string[]): string => names.map((name) => `${snake(name)} AS "${name}"`).join(', ');

/** The UTC instant of the start of a local day for a viewer's offset, as an ISO time. */
function utcStartOf(day: string, tzOffset: number, days = 0): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS + tzOffset * MINUTE_MS).toISOString();
}

/** The day `days` days after a local day. */
function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The days from `first` to `last`, both included; none when `last` is before `first`. */
function daysBetween(first: string, last: string): string[] {
  const days: string[] = [];
  for (let day = first; day <= last; day = shiftDay(day, 1)) days.push(day);
  return days;
}

/** The runs of consecutive days among days in order. */
function dayRuns(days: readonly string[]): { first: string; last: string }[] {
  const runs: { first: string; last: string }[] = [];
  for (const day of days) {
    const run = runs[runs.length - 1];
    if (run && shiftDay(run.last, 1) === day) run.last = day;
    else runs.push({ first: day, last: day });
  }
  return runs;
}

/** A statement over the quarter rows with the local key of their start in `format`. */
const quarterSelect = (format: string, where: string): string =>
  `SELECT to_char((at::timestamptz AT TIME ZONE 'UTC') - CAST(:tzOffset AS integer) * interval '1 minute', '${format}') AS key,
     at, backlog_id AS "backlogId", milestone_id AS "milestoneId", step, runtime, model, effort,
     ${columns(QUARTER_NUMBERS)}, ${columns(QUARTER_COUNTS)}
   FROM figure_quarters WHERE ${where} ORDER BY at, id`;

/** The rows of a local day summed by split: one row for each split, in the order each first appears. */
function summedBySplit(rows: readonly QuarterRow[], day: string, tzOffset: number): QuarterRow[] {
  const sums = new Map<string, QuarterRow>();
  for (const row of rows) {
    const { backlogId, milestoneId, step, runtime, model, effort } = row;
    const split = JSON.stringify([backlogId, milestoneId, step, runtime, model, effort]);
    const sum: QuarterRow = sums.get(split) ?? {
      backlogId,
      milestoneId,
      step,
      runtime,
      model,
      effort,
      key: day,
      at: utcStartOf(day, tzOffset),
      ...(Object.fromEntries(QUARTER_NUMBERS.map((name) => [name, 0])) as Record<NumberName, number>),
      ...(Object.fromEntries(QUARTER_COUNTS.map((name) => [name, {}])) as Record<CountName, Counts>),
    };
    for (const name of QUARTER_NUMBERS) sum[name] += row[name];
    for (const name of QUARTER_COUNTS) {
      for (const [key, count] of Object.entries(row[name])) sum[name][key] = (sum[name][key] ?? 0) + count;
    }
    sums.set(split, sum);
  }
  for (const sum of sums.values()) {
    for (const name of QUARTER_COUNTS) {
      sum[name] = Object.fromEntries(Object.entries(sum[name]).filter(([, count]) => count !== 0));
    }
  }
  return [...sums.values()];
}

/**
 * The one door for the figures above a run: it reads only the kept tables and the runs' own rows, and never a call,
 * step, loop, turn, event or document row.
 */
@Injectable()
export class FigureReads {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: Clock,
  ) {}

  /**
   * The quarter rows of the local days `from` to `to`, each with the local hour or day its start falls in. A local
   * midnight is the UTC instant `tzOffset` minutes after the same wall time in UTC, so a viewer at +5:30 or +5:45 gets
   * days cut at their own midnight.
   *
   * By the day, an ended local day comes as its rows summed by split, from a copy that a write to the day drops after
   * its commit; today and the days after it come as the database's quarter rows.
   */
  quarters(range: QuarterRange): Promise<QuarterRow[]> {
    if (range.backlogIds?.length === 0) return Promise.resolve([]);
    return range.unit === 'day' ? this.dayQuarters(range) : this.hourQuarters(range);
  }

  private hourQuarters(range: QuarterRange): Promise<QuarterRow[]> {
    const bounds = [
      ...(range.from === undefined ? [] : ['at >= :start']),
      ...(range.to === undefined ? [] : ['at < :end']),
      ...(range.backlogIds ? ['backlog_id IN (:...backlogIds)'] : []),
    ];
    if (bounds.length === 0) bounds.push('TRUE');
    return rows<QuarterRow>(this.dataSource, quarterSelect(`YYYY-MM-DD"T"HH24`, bounds.join(' AND ')), {
      backlogIds: range.backlogIds ?? [],
      tzOffset: range.tzOffset,
      start: range.from === undefined ? null : utcStartOf(range.from, range.tzOffset),
      end: range.to === undefined ? null : utcStartOf(range.to, range.tzOffset, 1),
    });
  }

  private async dayQuarters(range: QuarterRange): Promise<QuarterRow[]> {
    const { tzOffset } = range;
    const held = heldDaysOf<QuarterRow>(this.dataSource);
    const dropsAtStart = held.drops;
    const today = localDayOf(this.clock.now(), tzOffset);
    const ended = await this.endedDays(range, today, held, dropsAtStart);
    const { rows: heldRows, missing } = held.held(tzOffset, ended);
    const found = await this.readDays(range, today, missing);
    const byDay = new Map(missing.map((day) => [day, [] as QuarterRow[]]));
    for (const row of found) byDay.get(row.key)?.push(row);
    const summed = new Map([...byDay].map(([day, dayRows]) => [day, summedBySplit(dayRows, day, tzOffset)]));
    held.hold(tzOffset, summed, dropsAtStart);
    const wanted = [...heldRows, ...[...summed.values()].flat()].filter(
      (row) => !range.backlogIds || (row.backlogId !== null && range.backlogIds.includes(row.backlogId)),
    );
    return [...wanted, ...found.filter((row) => row.key >= today)].sort((a, b) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
    );
  }

  /** The local days of the range before today, from the first day with a quarter on. */
  private async endedDays(range: QuarterRange, today: string, held: HeldDays<QuarterRow>, dropsAtStart: number) {
    if (range.from !== undefined && range.from >= today) return [];
    const earliest = await this.earliestAt(held, dropsAtStart);
    if (earliest === null) return [];
    const first = localDayOf(Date.parse(earliest), range.tzOffset);
    const yesterday = shiftDay(today, -1);
    return daysBetween(
      range.from !== undefined && range.from > first ? range.from : first,
      range.to !== undefined && range.to < yesterday ? range.to : yesterday,
    );
  }

  /** The instant of the first quarter, null with none; read once, until a write before it. */
  private async earliestAt(held: HeldDays<QuarterRow>, dropsAtStart: number): Promise<string | null> {
    const known = held.earliest();
    if (known !== undefined) return known;
    const [first] = await rows<{ at: string | null }>(this.dataSource, 'SELECT MIN(at) AS at FROM figure_quarters');
    const at = first?.at ?? null;
    held.holdEarliest(at, dropsAtStart);
    return at;
  }

  /**
   * One statement for the days not held, every backlog so each day is held whole, one range for each run of
   * consecutive days, and for today and the days after it in the range, with the backlog filter.
   */
  private async readDays(range: QuarterRange, today: string, missing: readonly string[]): Promise<QuarterRow[]> {
    const { tzOffset } = range;
    const params: Record<string, unknown> = { tzOffset, backlogIds: range.backlogIds ?? [] };
    const parts = dayRuns(missing).map((run, index) => {
      params[`start_${index}`] = utcStartOf(run.first, tzOffset);
      params[`end_${index}`] = utcStartOf(run.last, tzOffset, 1);
      return `(at >= :start_${index} AND at < :end_${index})`;
    });
    const firstRaw = range.from !== undefined && range.from > today ? range.from : today;
    if (range.to === undefined || range.to >= firstRaw) {
      params.rawStart = utcStartOf(firstRaw, tzOffset);
      params.rawEnd = range.to === undefined ? null : utcStartOf(range.to, tzOffset, 1);
      const bounds = [
        'at >= :rawStart',
        ...(range.to === undefined ? [] : ['at < :rawEnd']),
        ...(range.backlogIds ? ['backlog_id IN (:...backlogIds)'] : []),
      ];
      parts.push(`(${bounds.join(' AND ')})`);
    }
    if (parts.length === 0) return [];
    return rows<QuarterRow>(this.dataSource, quarterSelect('YYYY-MM-DD', parts.join(' OR ')), params);
  }

  /** The totals of each scope that has any. */
  totals(scopes: string[]): Promise<TotalsRow[]> {
    if (scopes.length === 0) return Promise.resolve([]);
    return rows<TotalsRow>(
      this.dataSource,
      `SELECT scope, ${columns(TOTAL_NUMBERS)}, priciest_epic_usd AS "priciestEpicUsd", priciest_epic_key AS "priciestEpicKey",
         task_median_ms AS "taskMedianMs", epic_median_ms AS "epicMedianMs", task_median_cents AS "taskMedianCents",
         epic_median_cents AS "epicMedianCents", epic_median_tasks AS "epicMedianTasks",
         epic_micro AS "epicMicro", epic_ms AS "epicMs", epic_timed AS "epicTimed", subtask_count AS "subtaskCount",
         subtask_micro AS "subtaskMicro", subtask_ms AS "subtaskMs", subtask_timed AS "subtaskTimed",
         shape_epics AS "shapeEpics", shape_subtasks AS "shapeSubtasks", returns, kinds
       FROM figure_totals WHERE scope IN (:...scopes) ORDER BY scope`,
      { scopes },
    );
  }

  /**
   * The returns of the runs with these keys, their subtasks' included, among the runs created or done at `since` or later
   * (every run for null): a run the range does not list has none here.
   */
  async returnsOf(since: string | null, keys: readonly string[]): Promise<Map<string, number>> {
    if (keys.length === 0) return new Map();
    const found = await rows<{ key: string; returns: number }>(
      this.dataSource,
      `SELECT run.key AS key, run.returns + run.subtasks_returns AS returns
       FROM runs run JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
       WHERE run.key IN (:...keys)
         ${since === null ? '' : 'AND (run.created_at >= :since OR run.done_at >= :since OR top.done_at >= :since)'}`,
      { since, keys },
    );
    return new Map(found.map(({ key, returns }) => [key, returns]));
  }

  /** The ids of the backlogs that hold the runs with these keys, each run counted under its top-level run's backlog. */
  async backlogIdsOf(keys: readonly string[]): Promise<number[]> {
    if (keys.length === 0) return [];
    const found = await rows<{ backlogId: number }>(
      this.dataSource,
      `SELECT DISTINCT top.backlog_id AS "backlogId" FROM runs run
       JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
       WHERE run.key IN (:...keys) AND top.backlog_id IS NOT NULL`,
      { keys },
    );
    return found.map(({ backlogId }) => backlogId);
  }

  /** The epic with this key, null when it is gone: the one read of the run behind the priciest epic of the kept totals. */
  async priciestEpic(key: string): Promise<PriciestEpicRow | null> {
    const [epic] = await rows<PriciestEpicRow>(
      this.dataSource,
      `SELECT run.key AS key, COALESCE(NULLIF(run.title, ''), run.key) AS title, run.created_at AS "createdAt",
         run.done_at AS "doneAt", run.returns + run.subtasks_returns AS returns,
         CAST((SELECT COUNT(*) FROM runs child WHERE child.parent_run_id = run.id AND NOT ${skippedRunSql('child')}) AS integer) AS tasks
       FROM runs run WHERE run.key = :key`,
      { key },
    );
    return epic ?? null;
  }

  /** When the first run of all was created and the first quarter that holds a backlog planner turn starts; null before any. */
  async firstTimes(): Promise<{ firstRunAt: string | null; plannerAt: string | null }> {
    const [first] = await rows<{ firstRunAt: string | null; plannerAt: string | null }>(
      this.dataSource,
      `SELECT (SELECT MIN(created_at) FROM runs) AS "firstRunAt",
         (SELECT MIN(at) FROM figure_quarters WHERE step = :step) AS "plannerAt"`,
      { step: PLANNER_STEP },
    );
    return first ?? { firstRunAt: null, plannerAt: null };
  }

  /**
   * One row per run created or done at `since` or later (every run for null), with the run's own kept figures, its
   * state and the backlog and milestone of its top-level run. With a `since` it also lists the subtasks of the
   * top-level runs done at `since` or later, whenever they were created. The runs of a range are found by their indexes.
   */
  runRows(since: string | null): Promise<RunFiguresRow[]> {
    return rows<RunFiguresRow>(
      this.dataSource,
      `WITH ${inRangeSql(since !== null)}
       SELECT run.id AS id, run.key AS key, run.parent_run_id AS "parentRunId", run.created_at AS "createdAt",
         run.done_at AS "doneAt", run.status AS status, run.state AS state, run.merge_outcome AS "mergeOutcome",
         ${plannedColumn('run')}, run.title AS title, top.backlog_id AS "backlogId", top.milestone_id AS "milestoneId",
         run.spent_usd AS "spentUsd", run.tokens AS tokens, run.returns AS returns, run.active_ms AS "activeMs",
         run.shell_edits AS "shellEdits", run.runtimes AS runtimes, run.requirements_met AS "requirementsMet",
         run.requirements_total AS "requirementsTotal", run.subtasks_usd AS "subtasksUsd",
         run.subtasks_tokens AS "subtasksTokens", run.subtasks_returns AS "subtasksReturns",
         run.subtasks_active_ms AS "subtasksActiveMs"
       FROM in_range JOIN runs run ON run.id = in_range.id JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
       ORDER BY run.id`,
      { since },
    );
  }
}
