import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, Not } from 'typeorm';
import { KeyedQueue } from '../../core/runtime/keyed-queue';
import { rows, write } from '../database/raw-query';
import { transaction } from '../database/transaction';
import { addChatSpend, addToParent, addToTotals, runScope, scopesOf } from '../kept-figures/figure-writes';
import { AgentExchangeEntity } from './agent-exchange.entity';
import type {
  AgentCallRow,
  CallEnd,
  CallStart,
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
  private readonly queue = new KeyedQueue<number>({ owner: 'AgentCallRepository' });

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Opens the row of a call that starts now. It is persisted at once, so a call that dies leaves it. */
  open(draft: CallStart): Promise<number> {
    return transaction(this.dataSource, async (manager) => {
      const id = await this.insert(manager, this.startValues(draft));
      if (draft.requestText !== '') {
        await write(
          manager,
          `INSERT INTO agent_exchange_texts (id, request_text, response_text) VALUES (:id, :requestText, '')`,
          {
            id,
            requestText: draft.requestText,
          },
        );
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
        const [row] = await rows<{
          usage: string | null;
          prices: string | null;
          runKey: string | null;
          turnKey: string | null;
          chatId: string | null;
        }>(
          manager,
          `SELECT usage, prices, run_key AS "runKey", turn_key AS "turnKey", chat_id AS "chatId"
           FROM agent_exchanges WHERE id = :id`,
          { id },
        );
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
        await write(
          manager,
          `UPDATE agent_exchanges SET
             input_tokens = input_tokens + :input, cache_read_tokens = cache_read_tokens + :cacheRead,
             cache_write_tokens = cache_write_tokens + :cacheWrite, output_tokens = output_tokens + :output,
             first_cache_read_tokens = COALESCE(first_cache_read_tokens, :cacheRead),
             last_prompt_tokens = COALESCE(:promptTokens, last_prompt_tokens),
             own_usd = own_usd + :usd, usage = :usage, prices = :prices WHERE id = :id`,
          {
            input: own.input,
            cacheRead: own.cacheRead,
            cacheWrite: own.cacheWrite,
            output: own.output,
            promptTokens: promptTokens === undefined ? own.input + own.cacheRead + own.cacheWrite : promptTokens,
            usd: own.usd,
            usage: JSON.stringify(usage),
            prices: JSON.stringify(prices),
            id,
          },
        );
        await this.keepFigures(manager, row, own);
      }),
    );
  }

  /** Adds the request to the figures its run, its epic, its scopes, its planner turn and its chat keep, in the transaction of the row. */
  private async keepFigures(
    manager: EntityManager,
    row: { runKey: string | null; turnKey: string | null; chatId: string | null } | undefined,
    own: Omit<RequestUsage, 'price'>,
  ): Promise<void> {
    const tokensIn = own.input + own.cacheRead + own.cacheWrite;
    if (row?.runKey) await this.keepRunFigures(manager, row.runKey, own.usd, tokensIn + own.output);
    if (row?.turnKey) await this.keepTurnFigures(manager, row.turnKey, own.usd, tokensIn, own.output);
    if (row?.chatId) await addChatSpend(manager, row.chatId, own.usd);
  }

  /** The run's own figures, then its epic's and its scopes'. */
  private async keepRunFigures(manager: EntityManager, runKey: string, usd: number, tokens: number): Promise<void> {
    const [run] = await rows<{ id: number; parentRunId: number | null }>(
      manager,
      `UPDATE runs SET spent_usd = spent_usd + :usd, tokens = tokens + :tokens WHERE key = :runKey
       RETURNING id, parent_run_id AS "parentRunId"`,
      { usd, tokens, runKey },
    );
    if (!run) return;
    if (run.parentRunId !== null) {
      await addToParent(manager, run.parentRunId, { usd, tokens, returns: 0, activeMs: 0 });
    }
    await addToTotals(manager, (await runScope(manager, run.id)).scopes, { taskUsd: usd, tokens });
  }

  /** The turn's own figures, then its backlog's and milestone's. */
  private async keepTurnFigures(
    manager: EntityManager,
    turnKey: string,
    usd: number,
    tokensIn: number,
    tokensOut: number,
  ): Promise<void> {
    const [turn] = await rows<{ backlogId: number; milestoneId: number | null }>(
      manager,
      `UPDATE backlog_turns SET usd = usd + :usd, tokens_in = tokens_in + :tokensIn, tokens_out = tokens_out + :tokensOut
       WHERE turn_key = :turnKey RETURNING backlog_id AS "backlogId", milestone_id AS "milestoneId"`,
      { usd, tokensIn, tokensOut, turnKey },
    );
    if (!turn) return;
    await addToTotals(manager, scopesOf(turn.backlogId, turn.milestoneId), {
      plannerUsd: usd,
      tokens: tokensIn + tokensOut,
    });
  }

  /** Says that the sums of these rows are the CLI's final usage. The sums themselves are not touched. */
  async markUsageFinal(ids: number[]): Promise<void> {
    await Promise.all(
      ids.map((id) =>
        this.queue.run(id, async () => {
          await write(this.dataSource, `UPDATE agent_exchanges SET usage_from = 'final' WHERE id = :id`, { id });
        }),
      ),
    );
  }

  finish(id: number, end: CallEnd): Promise<void> {
    return this.queue.run(id, () =>
      transaction(this.dataSource, async (manager) => {
        const [before] = await rows<{ chatId: string | null; ownUsd: number }>(
          manager,
          'SELECT chat_id AS "chatId", own_usd AS "ownUsd" FROM agent_exchanges WHERE id = :id',
          { id },
        );
        await write(
          manager,
          `UPDATE agent_exchanges SET
             end_kind = :endKind, finished_at = :finishedAt, duration_ms = :durationMs, chat_id = COALESCE(:chatId, chat_id),
             error_class = :errorClass, error_text = :errorText, exit_code = :exitCode, kill_reason = :killReason,
             limit_window = :limitWindow, limit_resets_at = :limitResetsAt, refused_reason = :refusedReason,
             stop_reason = :stopReason, reported_usd = :reportedUsd, reported_tokens_in = :reportedTokensIn,
             reported_tokens_out = :reportedTokensOut
           WHERE id = :id`,
          {
            endKind: end.endKind,
            finishedAt: end.finishedAt,
            durationMs: end.durationMs,
            chatId: end.chatId ?? null,
            errorClass: end.errorClass ?? null,
            errorText: end.errorText ?? null,
            exitCode: end.exitCode ?? null,
            killReason: end.killReason ?? null,
            limitWindow: end.limitWindow ?? null,
            limitResetsAt: end.limitResetsAt ?? null,
            refusedReason: end.refusedReason ?? null,
            stopReason: end.stopReason ?? null,
            reportedUsd: end.reported?.usd ?? null,
            reportedTokensIn: end.reported?.tokensIn ?? null,
            reportedTokensOut: end.reported?.tokensOut ?? null,
            id,
          },
        );
        if (end.responseText !== '') {
          await write(
            manager,
            `INSERT INTO agent_exchange_texts (id, request_text, response_text) VALUES (:id, '', :responseText)
             ON CONFLICT(id) DO UPDATE SET response_text = excluded.response_text`,
            { id, responseText: end.responseText },
          );
        }
        if (before && end.chatId) await this.moveChatSpend(manager, before, end.chatId);
      }),
    );
  }

  /** The chat of a call can change at its end: its id is first known then, or a fresh chat replaces one the CLI no longer has. What the call spent so far goes with it. */
  private async moveChatSpend(
    manager: EntityManager,
    before: { chatId: string | null; ownUsd: number },
    chatId: string,
  ): Promise<void> {
    if (before.chatId === chatId) return;
    const usd = Number(before.ownUsd);
    if (before.chatId !== null) await addChatSpend(manager, before.chatId, -usd);
    await addChatSpend(manager, chatId, usd);
  }

  setTies(id: number, ties: Tie[]): Promise<void> {
    return this.queue.run(id, async () => {
      await write(this.dataSource, 'UPDATE agent_exchanges SET ties = :ties WHERE id = :id', {
        ties: JSON.stringify(ties),
        id,
      });
    });
  }

  /** Links the given rows to a stored visit. A row a visit already holds stays with it: a failover's last result lists the rows of the limited visit before it. */
  async linkVisit(ids: number[], statId: number, manager: EntityManager = this.dataSource.manager): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await write(
      manager,
      'UPDATE agent_exchanges SET step_stat_id = :statId WHERE step_stat_id = 0 AND id IN (:...ids)',
      {
        statId,
        ids,
      },
    );
  }

  /** Ends the rows of a scope that a dead process left open, as failed. Their cost stays as it was streamed. */
  async closeLeftOpen(scope: OpenScope, finishedAt: string): Promise<void> {
    const [where, value] =
      'attemptId' in scope ? ['attempt_id = :scope', scope.attemptId] : ['turn_key = :scope', scope.turnKey];
    await write(
      this.dataSource,
      `UPDATE agent_exchanges SET end_kind = 'failed', error_text = 'process died', finished_at = :finishedAt
       WHERE end_kind = 'running' AND ${where}`,
      { finishedAt, scope: value },
    );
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
    const spent = await rows<{ runKey: string; usd: number | null }>(
      this.dataSource,
      `SELECT run_key AS "runKey", SUM(own_usd) AS usd FROM agent_exchanges
       WHERE run_key IN (:...runKeys) GROUP BY run_key`,
      { runKeys },
    );
    return new Map(spent.map((row) => [row.runKey, Number(row.usd) || 0]));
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

  /** Inserts a row from its columns. */
  private async insert(manager: EntityManager, values: Values): Promise<number> {
    const names = Object.keys(values);
    const [inserted] = await rows<{ id: number }>(
      manager,
      `INSERT INTO agent_exchanges (${names.join(', ')})
       VALUES (${names.map((name) => `:${name}`).join(', ')}) RETURNING id`,
      values,
    );
    return Number(inserted.id);
  }

  /** One row of the log by its id; null when there is none. */
  row(id: number): Promise<AgentCallRow | null> {
    return this.dataSource.getRepository(AgentExchangeEntity).findOne({ where: { id } });
  }
}
