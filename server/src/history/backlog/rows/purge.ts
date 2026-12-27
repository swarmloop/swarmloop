import type { EntityManager } from 'typeorm';
import { rows, write } from '../../database/raw-query';
import {
  addToTotals,
  negated,
  quarterOf,
  snake,
  TOTAL_NUMBERS,
  type TotalFigures,
} from '../../kept-figures/figure-writes';
import { noteQuarter } from '../../kept-figures/quarter-commits';

/**
 * Removes every row of a backlog that is marked as deleted and its figures, in the caller's transaction. Each statement
 * is set-based and reaches its rows by an index, so their number does not grow with the data. The runs of the backlog
 * must be gone already: a run still stored makes the purge refuse, and its removal is tried again.
 */
export async function purgeBacklog(manager: EntityManager, backlogId: number, chatKey: string): Promise<void> {
  const [stored] = await rows(manager, 'SELECT id FROM runs WHERE backlog_id = :backlogId LIMIT 1', { backlogId });
  if (stored) throw new Error(`backlog ${backlogId} still has a run stored; its removal is tried again`);
  const params = { backlogId, chatKey };
  const turnKeys = 'SELECT turn_key FROM backlog_turns WHERE backlog_id = :backlogId';
  // Each side of an OR is its own statement: an IN (subquery) under an OR is not reached by an index.
  for (const side of [`turn_key IN (${turnKeys})`, 'chat_id = :chatKey']) {
    await write(
      manager,
      `DELETE FROM agent_exchange_texts WHERE id IN (SELECT id FROM agent_exchanges WHERE ${side})`,
      params,
    );
  }
  for (const side of [`turn_key IN (${turnKeys})`, 'chat_id = :chatKey']) {
    await write(manager, `DELETE FROM agent_exchanges WHERE ${side}`, params);
  }
  await write(manager, `DELETE FROM agent_steps WHERE owner_key IN (${turnKeys})`, params);
  await write(manager, 'DELETE FROM agent_steps WHERE owner_key = :chatKey', params);
  await foldTotals(manager, backlogId);
  await write(
    manager,
    'DELETE FROM backlog_requirements WHERE milestone_id IN (SELECT id FROM backlog_milestones WHERE backlog_id = :backlogId)',
    params,
  );
  await write(manager, 'DELETE FROM figure_totals WHERE scope IN (:backlogScope, :itemsScope)', {
    ...params,
    backlogScope: `backlog:${backlogId}`,
    itemsScope: `items:${backlogId}`,
  });
  await write(
    manager,
    `DELETE FROM figure_totals WHERE scope IN (SELECT 'milestone:' || id FROM backlog_milestones WHERE backlog_id = :backlogId)`,
    params,
  );
  const quarters = await rows<{ at: string }>(
    manager,
    'DELETE FROM figure_quarters WHERE backlog_id = :backlogId RETURNING at',
    params,
  );
  for (const { at } of quarters) noteQuarter(manager, quarterOf(at));
  for (const table of [
    'backlog_turns',
    'backlog_messages',
    'backlog_message_totals',
    'backlog_events',
    'backlog_decisions',
    'checks_reports',
    'checks_baselines',
  ]) {
    await write(manager, `DELETE FROM ${table} WHERE backlog_id = :backlogId`, params);
  }
  await write(manager, 'DELETE FROM backlog_milestones WHERE backlog_id = :backlogId', params);
  await write(manager, 'DELETE FROM backlogs WHERE id = :backlogId', params);
}

/**
 * Takes what the backlog's own totals still hold out of `all`: the planner's spend and tokens and its chat's person
 * messages, which no run took back. The row is read once and added with its negation, so `all` keeps what the other
 * backlogs and the runs outside them added.
 */
async function foldTotals(manager: EntityManager, backlogId: number): Promise<void> {
  const [total] = await rows<
    Record<string, unknown> & { returns: Record<string, number>; kinds: Record<string, number> }
  >(
    manager,
    `SELECT ${TOTAL_NUMBERS.map((name) => `${snake(name)} AS "${name}"`).join(', ')}, returns, kinds
       FROM figure_totals WHERE scope = :scope`,
    { scope: `backlog:${backlogId}` },
  );
  if (!total) return;
  const figures: TotalFigures = {
    ...Object.fromEntries(TOTAL_NUMBERS.map((name) => [name, Number(total[name])])),
    returns: total.returns,
    kinds: total.kinds,
  };
  await addToTotals(manager, ['all'], negated(figures));
}
