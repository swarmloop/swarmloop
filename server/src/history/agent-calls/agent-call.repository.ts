import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, Not } from 'typeorm';
import { KeyedQueue } from '../../core/runtime/keyed-queue';
import { transaction } from '../database/transaction';
import { AgentExchangeEntity } from './agent-exchange.entity';
import type {
  AgentCallRow,
  CallEnd,
  CallStart,
  CallTotals,
  ModelPrice,
  ModelUsage,
  OpenScope,
  RequestUsage,
  Tie,
} from './agent-call';

type Values = Record<string, string | number | null>;

function parse<T>(text: string | null, fallback: T): T {
  return text ? (JSON.parse(text) as T) : fallback;
}

/** The one writer of the log, `agent_exchanges`: one row per call, helper, failover and ping. Its reads are plain sums over rows; nothing derived is stored. The prompt and answer of a call are not in its row: they are in `agent_exchange_texts`, which no sum reads. */
@Injectable()
export class AgentCallRepository {
  /** Writes to one row run one after another. The failure of one write does not stop the next. */
  private readonly queue = new KeyedQueue<number>();

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Opens the row of a call that starts now. It is persisted at once, so a call that dies leaves it. */
  open(draft: CallStart): Promise<number> {
    return transaction(this.dataSource, async (manager) => {
      const id = await this.insert(manager, this.startValues(draft));
      if (draft.requestText !== '') {
        await manager.query(`INSERT INTO agent_exchange_texts (id, request_text, response_text) VALUES (?, ?, '')`, [
          id,
          draft.requestText,
        ]);
      }
      return id;
    });
  }

  private startValues(draft: CallStart): Values {
    return {
      kind: draft.kind,
      step_stat_id: 0,
      started_at: draft.startedAt,
      finished_at: '',
      duration_ms: 0,
      end_kind: 'running',
      parent_id: draft.parentId ?? null,
      previous_id: draft.previousId ?? null,
      replaces_id: draft.replacesId ?? null,
      run_key: draft.runKey ?? null,
      turn_key: draft.turnKey ?? null,
      backlog: draft.backlog ?? null,
      task_slug: draft.taskSlug ?? null,
      epic_key: draft.epicKey ?? null,
      step: draft.step ?? null,
      planner_level: draft.plannerLevel ?? null,
      purpose: draft.purpose ?? null,
      start_reason: draft.startReason ?? null,
      attempt_id: draft.attemptId ?? null,
      chat_id: draft.chatId ?? null,
      resumed: draft.resumed ? 1 : 0,
      chat_idle_min: draft.chatIdleMin ?? null,
      runtime: draft.runtime,
      model: draft.model,
      effort: draft.effort ?? null,
      usage_from: 'lines',
      kept: 1,
    };
  }

  /** Adds one model request to the row's own sums and to its per-model usage, in the same write. The first request also sets what the row's first request read from the cache, once. `promptTokens` is the whole prompt of the request (its input and cache tokens), which a caller that adds only a part of the request passes; it is the request's own sum when left out, and null leaves the row's last prompt size as it is. */
  addRequest(id: number, request: RequestUsage, promptTokens?: number | null): Promise<void> {
    return this.queue.run(id, () =>
      transaction(this.dataSource, async (manager) => {
        const [row] = await manager.query<
          { usage: string | null; prices: string | null; runKey: string | null; turnKey: string | null }[]
        >(`SELECT usage, prices, run_key AS runKey, turn_key AS turnKey FROM agent_exchanges WHERE id = ?`, [id]);
        const usage = parse<ModelUsage[]>(row?.usage ?? null, []);
        const prices = parse<Record<string, ModelPrice>>(row?.prices ?? null, {});
        const { price, ...own } = request;
        const known = usage.find((entry) => entry.model === own.model);
        if (known) {
          known.input += own.input;
          known.cacheRead += own.cacheRead;
          known.cacheWrite += own.cacheWrite;
          known.output += own.output;
          known.usd += own.usd;
        } else {
          usage.push(own);
        }
        prices[own.model] = price;
        await manager.query(
          `UPDATE agent_exchanges SET
             input_tokens = input_tokens + ?, cache_read_tokens = cache_read_tokens + ?,
             cache_write_tokens = cache_write_tokens + ?, output_tokens = output_tokens + ?,
             first_cache_read_tokens = COALESCE(first_cache_read_tokens, ?), last_prompt_tokens = COALESCE(?, last_prompt_tokens),
             own_usd = own_usd + ?, usage = ?, prices = ? WHERE id = ?`,
          [
            own.input,
            own.cacheRead,
            own.cacheWrite,
            own.output,
            own.cacheRead,
            promptTokens === undefined ? own.input + own.cacheRead + own.cacheWrite : promptTokens,
            own.usd,
            JSON.stringify(usage),
            JSON.stringify(prices),
            id,
          ],
        );
        await this.keepFigures(manager, row, own);
      }),
    );
  }

  /** Adds the request to the figures its run and its planner turn keep, in the transaction of the row. */
  private async keepFigures(
    manager: EntityManager,
    row: { runKey: string | null; turnKey: string | null } | undefined,
    own: Omit<RequestUsage, 'price'>,
  ): Promise<void> {
    const promptTokens = own.input + own.cacheRead + own.cacheWrite;
    if (row?.runKey) {
      await manager.query(`UPDATE runs SET spent_usd = spent_usd + ?, tokens = tokens + ? WHERE key = ?`, [
        own.usd,
        promptTokens + own.output,
        row.runKey,
      ]);
    }
    if (row?.turnKey) {
      await manager.query(
        `UPDATE backlog_turns SET usd = usd + ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE turn_key = ?`,
        [own.usd, promptTokens, own.output, row.turnKey],
      );
    }
  }

  /** Says that the sums of these rows are the CLI's final usage. The sums themselves are not touched. */
  async markUsageFinal(ids: number[]): Promise<void> {
    await Promise.all(
      ids.map((id) =>
        this.queue.run(id, async () => {
          await this.dataSource.query(`UPDATE agent_exchanges SET usage_from = 'final' WHERE id = ?`, [id]);
        }),
      ),
    );
  }

  finish(id: number, end: CallEnd): Promise<void> {
    return this.queue.run(id, () =>
      transaction(this.dataSource, async (manager) => {
        await manager.query(
          `UPDATE agent_exchanges SET
             end_kind = ?, finished_at = ?, duration_ms = ?, chat_id = COALESCE(?, chat_id),
             error_class = ?, error_text = ?, exit_code = ?, kill_reason = ?, limit_window = ?, limit_resets_at = ?,
             refused_reason = ?, stop_reason = ?, reported_usd = ?, reported_tokens_in = ?, reported_tokens_out = ?
           WHERE id = ?`,
          [
            end.endKind,
            end.finishedAt,
            end.durationMs,
            end.chatId ?? null,
            end.errorClass ?? null,
            end.errorText ?? null,
            end.exitCode ?? null,
            end.killReason ?? null,
            end.limitWindow ?? null,
            end.limitResetsAt ?? null,
            end.refusedReason ?? null,
            end.stopReason ?? null,
            end.reported?.usd ?? null,
            end.reported?.tokensIn ?? null,
            end.reported?.tokensOut ?? null,
            id,
          ],
        );
        if (end.responseText !== '') {
          await manager.query(
            `INSERT INTO agent_exchange_texts (id, request_text, response_text) VALUES (?, '', ?)
             ON CONFLICT(id) DO UPDATE SET response_text = excluded.response_text`,
            [id, end.responseText],
          );
        }
      }),
    );
  }

  setTies(id: number, ties: Tie[]): Promise<void> {
    return this.queue.run(id, async () => {
      await this.dataSource.query(`UPDATE agent_exchanges SET ties = ? WHERE id = ?`, [JSON.stringify(ties), id]);
    });
  }

  /** Links the given rows to a stored visit. A row a visit already holds stays with it: a failover's last result lists the rows of the limited visit before it. */
  async linkVisit(ids: number[], statId: number, manager: EntityManager = this.dataSource.manager): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await manager.query(
      `UPDATE agent_exchanges SET step_stat_id = ? WHERE step_stat_id = 0 AND id IN (${ids.map(() => '?').join(', ')})`,
      [statId, ...ids],
    );
  }

  /** Ends the rows of a scope that a dead process left open, as failed. Their cost stays as it was streamed. */
  async closeLeftOpen(scope: OpenScope, finishedAt: string): Promise<void> {
    const [where, value] = 'attemptId' in scope ? [`attempt_id = ?`, scope.attemptId] : [`turn_key = ?`, scope.turnKey];
    await this.dataSource.query(
      `UPDATE agent_exchanges SET end_kind = 'failed', error_text = 'process died', finished_at = ?
       WHERE end_kind = 'running' AND ${where}`,
      [finishedAt, value],
    );
  }

  async spendOfRun(runKey: string): Promise<number> {
    return (await this.totals('run_key', runKey)).usd;
  }

  async tokensOfRun(runKey: string): Promise<number> {
    return (await this.totals('run_key', runKey)).tokens;
  }

  async spendOfTurn(turnKey: string): Promise<number> {
    return (await this.totals('turn_key', turnKey)).usd;
  }

  /** What the calls of one backlog turn read (input plus cache read plus cache write) and wrote, in one query. */
  async turnTokens(turnKey: string): Promise<{ tokensIn: number; tokensOut: number }> {
    const [row] = await this.dataSource.query<{ tokensIn: number | null; tokensOut: number | null }[]>(
      `SELECT SUM(input_tokens + cache_read_tokens + cache_write_tokens) AS tokensIn, SUM(output_tokens) AS tokensOut
       FROM agent_exchanges WHERE turn_key = ?`,
      [turnKey],
    );
    return { tokensIn: Number(row?.tokensIn) || 0, tokensOut: Number(row?.tokensOut) || 0 };
  }

  async spendOfChat(chatId: string): Promise<number> {
    return (await this.totals('chat_id', chatId)).usd;
  }

  /** The rows of an attempt that no stored visit holds yet, in order. */
  rowsOfAttempt(attemptId: string): Promise<AgentCallRow[]> {
    return this.dataSource.getRepository(AgentExchangeEntity).find({
      where: { attemptId, stepStatId: 0 },
      order: { id: 'ASC' },
    });
  }

  /** Every row an attempt wrote for a step, helpers included, whether or not a visit holds it, in order. */
  rowsOfAttemptStep(attemptId: string, step: string): Promise<AgentCallRow[]> {
    return this.dataSource
      .getRepository(AgentExchangeEntity)
      .find({ where: { attemptId, step }, order: { id: 'ASC' } });
  }

  /** The cost of each of these runs, in one query. A run with no row is absent. */
  async spendOfRuns(runKeys: string[]): Promise<Map<string, number>> {
    if (runKeys.length === 0) return new Map();
    const rows: { runKey: string; usd: number | null }[] = await this.dataSource.query(
      `SELECT run_key AS runKey, SUM(own_usd) AS usd FROM agent_exchanges
       WHERE run_key IN (${runKeys.map(() => '?').join(', ')}) GROUP BY run_key`,
      runKeys,
    );
    return new Map(rows.map((row) => [row.runKey, Number(row.usd) || 0]));
  }

  /** The rows linked to a stored visit, in order. */
  rowsOfVisit(statId: number): Promise<AgentCallRow[]> {
    return this.dataSource
      .getRepository(AgentExchangeEntity)
      .find({ where: { stepStatId: statId }, order: { id: 'ASC' } });
  }

  /** The last call of a chat, a past ping row included and a past ping-stop mark left out: the call the next one follows. */
  async lastCallOfChat(chatId: string): Promise<AgentCallRow | null> {
    return this.dataSource
      .getRepository(AgentExchangeEntity)
      .findOne({ where: { chatId, kind: Not('ping-stop') }, order: { id: 'DESC' } });
  }

  private async totals(column: 'run_key' | 'turn_key' | 'chat_id', value: string): Promise<CallTotals> {
    const [row] = await this.dataSource.query<{ usd: number | null; tokens: number | null }[]>(
      `SELECT SUM(own_usd) AS usd, SUM(input_tokens + cache_read_tokens + cache_write_tokens + output_tokens) AS tokens
       FROM agent_exchanges WHERE ${column} = ?`,
      [value],
    );
    return { usd: Number(row?.usd) || 0, tokens: Number(row?.tokens) || 0 };
  }

  /** Inserts a row from its columns. */
  private async insert(manager: EntityManager, values: Values): Promise<number> {
    const names = Object.keys(values);
    const rows = await manager.query<{ id: number }[]>(
      `INSERT INTO agent_exchanges (${names.join(', ')})
       VALUES (${names.map(() => '?').join(', ')}) RETURNING id`,
      names.map((name) => values[name]),
    );
    return rows[0].id;
  }

  /** One row of the log by its id; null when there is none. */
  row(id: number): Promise<AgentCallRow | null> {
    return this.dataSource.getRepository(AgentExchangeEntity).findOne({ where: { id } });
  }
}
