import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { rows } from '../database/raw-query';
import { plannedColumn } from '../run-state';
import {
  PLANNER_STEP,
  QUARTER_COUNTS,
  QUARTER_NUMBERS,
  snake,
  TOTAL_NUMBERS,
  type Counts,
  type QuarterSplit,
} from './figure-writes';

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
  returns: Counts;
  kinds: Counts;
};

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

/**
 * The one door for the figures above a run: it reads only the kept tables and the runs' own rows, and never a call,
 * step, loop, turn, event or document row.
 */
@Injectable()
export class FigureReads {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The quarter rows of the local days `from` to `to`, each with the local hour or day its start falls in. A local
   * midnight is the UTC instant `tzOffset` minutes after the same wall time in UTC, so a viewer at +5:30 or +5:45 gets
   * days cut at their own midnight.
   */
  quarters(range: QuarterRange): Promise<QuarterRow[]> {
    if (range.backlogIds?.length === 0) return Promise.resolve([]);
    const format = range.unit === 'day' ? 'YYYY-MM-DD' : `YYYY-MM-DD"T"HH24`;
    const bounds = [
      ...(range.from === undefined ? [] : ['at >= :start']),
      ...(range.to === undefined ? [] : ['at < :end']),
      ...(range.backlogIds ? ['backlog_id IN (:...backlogIds)'] : []),
    ];
    if (bounds.length === 0) bounds.push('TRUE');
    return rows<QuarterRow>(
      this.dataSource,
      `SELECT to_char((at::timestamptz AT TIME ZONE 'UTC') - CAST(:tzOffset AS integer) * interval '1 minute', '${format}') AS key,
         at, backlog_id AS "backlogId", milestone_id AS "milestoneId", step, runtime, model, effort,
         ${columns(QUARTER_NUMBERS)}, ${columns(QUARTER_COUNTS)}
       FROM figure_quarters WHERE ${bounds.join(' AND ')} ORDER BY at, id`,
      {
        backlogIds: range.backlogIds ?? [],
        tzOffset: range.tzOffset,
        start: range.from === undefined ? null : utcStartOf(range.from, range.tzOffset),
        end: range.to === undefined ? null : utcStartOf(range.to, range.tzOffset, 1),
      },
    );
  }

  /** The totals of each scope that has any. */
  totals(scopes: string[]): Promise<TotalsRow[]> {
    if (scopes.length === 0) return Promise.resolve([]);
    return rows<TotalsRow>(
      this.dataSource,
      `SELECT scope, ${columns(TOTAL_NUMBERS)}, priciest_epic_usd AS "priciestEpicUsd", priciest_epic_key AS "priciestEpicKey", returns, kinds
       FROM figure_totals WHERE scope IN (:...scopes) ORDER BY scope`,
      { scopes },
    );
  }

  /** What a chat has spent so far; 0 for a chat with no call. */
  async chatSpend(chatId: string): Promise<number> {
    const [found] = await rows<{ usd: number }>(this.dataSource, 'SELECT usd FROM chat_spend WHERE chat_id = :chatId', {
      chatId,
    });
    return found?.usd ?? 0;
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
   * top-level runs done at `since` or later, whenever they were created. `backlogIds` leaves the other backlogs' runs out,
   * `keys` every run but those with these keys.
   */
  runRows(
    since: string | null,
    scope: { backlogIds?: readonly number[]; keys?: readonly string[] } = {},
  ): Promise<RunFiguresRow[]> {
    if (scope.backlogIds?.length === 0 || scope.keys?.length === 0) return Promise.resolve([]);
    const wanted = [
      ...(since === null ? [] : ['(run.created_at >= :since OR run.done_at >= :since OR top.done_at >= :since)']),
      ...(scope.backlogIds ? ['top.backlog_id IN (:...backlogIds)'] : []),
      ...(scope.keys ? ['run.key IN (:...keys)'] : []),
    ];
    return rows<RunFiguresRow>(
      this.dataSource,
      `SELECT run.id AS id, run.key AS key, run.parent_run_id AS "parentRunId", run.created_at AS "createdAt",
         run.done_at AS "doneAt", run.status AS status, run.state AS state, run.merge_outcome AS "mergeOutcome",
         ${plannedColumn('run')}, run.title AS title, top.backlog_id AS "backlogId", top.milestone_id AS "milestoneId",
         run.spent_usd AS "spentUsd", run.tokens AS tokens, run.returns AS returns, run.active_ms AS "activeMs",
         run.shell_edits AS "shellEdits", run.runtimes AS runtimes, run.requirements_met AS "requirementsMet",
         run.requirements_total AS "requirementsTotal", run.subtasks_usd AS "subtasksUsd",
         run.subtasks_tokens AS "subtasksTokens", run.subtasks_returns AS "subtasksReturns",
         run.subtasks_active_ms AS "subtasksActiveMs"
       FROM runs run JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
       ${wanted.length === 0 ? '' : `WHERE ${wanted.join(' AND ')}`} ORDER BY run.id`,
      { since, backlogIds: scope.backlogIds ?? [], keys: scope.keys ?? [] },
    );
  }

  /** The distinct backlogs of the top-level runs of the runs with these keys; none for a key no run has. */
  async backlogsOfRuns(keys: readonly string[]): Promise<number[]> {
    if (keys.length === 0) return [];
    const found = await rows<{ backlogId: number }>(
      this.dataSource,
      `SELECT DISTINCT top.backlog_id AS "backlogId" FROM runs run
         JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
       WHERE run.key IN (:...keys) AND top.backlog_id IS NOT NULL ORDER BY 1`,
      { keys },
    );
    return found.map(({ backlogId }) => backlogId);
  }
}
