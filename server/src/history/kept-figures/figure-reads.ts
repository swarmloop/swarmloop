import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { rows } from '../database/raw-query';
import { QUARTER_COUNTS, QUARTER_NUMBERS, snake, TOTAL_NUMBERS, type Counts, type QuarterSplit } from './figure-writes';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A local range: days `from` to `to` (`YYYY-MM-DD`) of a viewer whose offset is `tzOffset` minutes, the sign of `localHour` (IST is -330). */
interface QuarterRange {
  from: string;
  to: string;
  tzOffset: number;
  unit: 'hour' | 'day';
}

/** A quarter row with the viewer's local key of its start: `YYYY-MM-DD` for a day, `YYYY-MM-DDTHH` for an hour. */
type QuarterRow = QuarterSplit &
  Record<(typeof QUARTER_NUMBERS)[number], number> &
  Record<(typeof QUARTER_COUNTS)[number], Counts> & { at: string; key: string };

/** The kept totals of one scope. */
type TotalsRow = Record<(typeof TOTAL_NUMBERS)[number], number> & {
  scope: string;
  priciestEpicUsd: number;
  priciestEpicKey: string | null;
  returns: Counts;
};

/** A run's own kept figures: one row per run. */
interface RunFiguresRow {
  id: number;
  key: string;
  parentRunId: number | null;
  createdAt: string;
  doneAt: string | null;
  spentUsd: number;
  tokens: number;
  returns: number;
  activeMs: number;
  shellEdits: number;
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
    const format = range.unit === 'day' ? 'YYYY-MM-DD' : `YYYY-MM-DD"T"HH24`;
    return rows<QuarterRow>(
      this.dataSource,
      `SELECT to_char((at::timestamptz AT TIME ZONE 'UTC') - CAST(:tzOffset AS integer) * interval '1 minute', '${format}') AS key,
         at, backlog_id AS "backlogId", milestone_id AS "milestoneId", step, runtime, model, effort,
         ${columns(QUARTER_NUMBERS)}, ${columns(QUARTER_COUNTS)}
       FROM figure_quarters WHERE at >= :start AND at < :end ORDER BY at, id`,
      {
        tzOffset: range.tzOffset,
        start: utcStartOf(range.from, range.tzOffset),
        end: utcStartOf(range.to, range.tzOffset, 1),
      },
    );
  }

  /** The totals of each scope that has any. */
  totals(scopes: string[]): Promise<TotalsRow[]> {
    if (scopes.length === 0) return Promise.resolve([]);
    return rows<TotalsRow>(
      this.dataSource,
      `SELECT scope, ${columns(TOTAL_NUMBERS)}, priciest_epic_usd AS "priciestEpicUsd", priciest_epic_key AS "priciestEpicKey", returns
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

  /** One row per run created or done at `since` or later (every run for null), with the run's own kept figures. */
  runRows(since: string | null): Promise<RunFiguresRow[]> {
    return rows<RunFiguresRow>(
      this.dataSource,
      `SELECT id, key, parent_run_id AS "parentRunId", created_at AS "createdAt", done_at AS "doneAt",
         spent_usd AS "spentUsd", tokens, returns, active_ms AS "activeMs", shell_edits AS "shellEdits",
         requirements_met AS "requirementsMet", requirements_total AS "requirementsTotal",
         subtasks_usd AS "subtasksUsd", subtasks_tokens AS "subtasksTokens", subtasks_returns AS "subtasksReturns",
         subtasks_active_ms AS "subtasksActiveMs"
       FROM runs ${since === null ? '' : 'WHERE created_at >= :since OR done_at >= :since'} ORDER BY id`,
      { since },
    );
  }
}
