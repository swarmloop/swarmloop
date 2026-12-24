import type { EntityManager } from 'typeorm';
import { rows } from '../database/raw-query';
import { LoopEventEntity, RunEntity, StepStatEntity } from '../entities';
import { addActiveVisit, EMPTY_ACTIVE_PARTS, toDurationParts } from '../runs/reads/active-duration';
import { isReturn } from '../visits/loop-detail';
import {
  addToParent,
  addChatSpend,
  addToQuarter,
  addToTotals,
  agentWorkOf,
  limitKey,
  negated,
  returnFigures,
  returnKindOf,
  runScope,
  type Counts,
  type QuarterFigures,
  type QuarterSplit,
} from './figure-writes';
import { personMoments } from './person-messages';
import { refreshPriciestEpics, takeBackChildOutcome, takeBackOutcome } from './run-outcome';

/**
 * Takes back what a run added to the kept figures, in the caller's transaction and before its rows go: the writers
 * add by what a row adds, and this subtracts the same, row by row, from the quarter rows, the totals of its scopes and
 * the columns of its parent. What the figures read of the rows then is what they read had the run never been.
 */
export async function takeBackRun(manager: EntityManager, runId: number): Promise<void> {
  const run = await manager.getRepository(RunEntity).findOneBy({ id: runId });
  if (!run) return;
  const { backlogId, milestoneId, scopes } = await runScope(manager, runId);
  const split: QuarterSplit = { backlogId, milestoneId, step: '', runtime: '', model: '', effort: '' };
  const activeMs = await takeBackVisits(manager, run, split);
  await takeBackChats(manager, runId);
  const { returns, kinds } = await takeBackReturns(manager, run, split);
  const people = await personMoments(manager, [runId]);
  for (const { at } of people) await takeBackQuarter(manager, at, split, { personMessages: 1 });
  await addToTotals(
    manager,
    scopes,
    negated({ taskUsd: run.spentUsd, tokens: run.tokens, activeMs, personMessages: people.length, returns, kinds }),
  );
  await takeBackChildOutcome(manager, run);
  if (run.parentRunId !== null) {
    await addToParent(manager, run.parentRunId, {
      usd: -run.spentUsd,
      tokens: -run.tokens,
      returns: -run.returns,
      activeMs: -activeMs,
    });
  }
  await takeBackOutcome(manager, runId);
  await refreshPriciestEpics(manager, runId);
}

/** Takes figures off the quarter row of a time. A time that is no date has no quarter row: the writers kept it in the totals only. */
async function takeBackQuarter(
  manager: EntityManager,
  at: string,
  split: QuarterSplit,
  figures: QuarterFigures,
): Promise<void> {
  if (!Number.isNaN(Date.parse(at))) await addToQuarter(manager, at, split, negated(figures));
}

/**
 * Takes each visit off the quarter row of its finish, with the active time it added by the incremental rule; gives their
 * sum. A limited launch is taken back as a visit and a limit but no agent visit, as the writer added it.
 */
async function takeBackVisits(manager: EntityManager, run: RunEntity, split: QuarterSplit): Promise<number> {
  const stats = await manager.getRepository(StepStatEntity).find({ where: { runId: run.id }, order: { id: 'ASC' } });
  const reportMs = new Map(stats.map((stat) => [stat.id, stat.reportMs]));
  let parts = EMPTY_ACTIVE_PARTS;
  let total = 0;
  for (const [at, part] of toDurationParts(stats, reportMs).entries()) {
    const stat = stats[at];
    const added = addActiveVisit(parts, part);
    parts = added.parts;
    total += added.addedMs;
    await takeBackQuarter(
      manager,
      stat.finishedAt,
      {
        ...split,
        step: stat.step,
        runtime: stat.runtime || run.runtime,
        model: stat.model ?? '',
        effort: stat.effort ?? '',
      },
      {
        usd: stat.usd,
        tokensIn: stat.tokensIn,
        tokensOut: stat.tokensOut,
        agentMs: stat.durationMs,
        ...agentWorkOf(stat),
        visits: 1,
        activeMs: added.addedMs,
        limits: { [limitKey(stat.status, stat.killReason)]: 1 },
      },
    );
  }
  return total;
}

/** Takes the spend of the call rows that go with the run's visits off the chats that kept it. */
async function takeBackChats(manager: EntityManager, runId: number): Promise<void> {
  const chats = await rows<{ chatId: string; usd: number }>(
    manager,
    `SELECT call.chat_id AS "chatId", SUM(call.own_usd) AS usd
       FROM agent_exchanges call JOIN step_stats step ON step.id = call.step_stat_id
       WHERE step.run_id = :runId AND call.chat_id IS NOT NULL GROUP BY call.chat_id`,
    { runId },
  );
  for (const { chatId, usd } of chats) await addChatSpend(manager, chatId, -Number(usd));
}

/** Takes each return off the quarter row of its record; gives the returns of the run by counter and by kind. */
async function takeBackReturns(
  manager: EntityManager,
  run: RunEntity,
  split: QuarterSplit,
): Promise<{ returns: Counts; kinds: Counts }> {
  const loops = await manager.getRepository(LoopEventEntity).find({ where: { runId: run.id }, order: { id: 'ASC' } });
  const returns: Counts = {};
  const kinds: Counts = {};
  for (const loop of loops.filter(isReturn)) {
    returns[loop.counter] = (returns[loop.counter] ?? 0) + 1;
    const kind = returnKindOf(loop);
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    await takeBackQuarter(manager, loop.createdAt, split, returnFigures(loop));
  }
  return { returns, kinds };
}
