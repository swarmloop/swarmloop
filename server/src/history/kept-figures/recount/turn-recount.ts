import type { EntityManager } from 'typeorm';
import { write } from '../../database/raw-query';

/** Sets each planner turn's money and tokens to the sums of its call rows, and marks those rows kept. */
export async function recountTurns(manager: EntityManager, turnKeys: string[] | 'all'): Promise<void> {
  if (turnKeys !== 'all' && turnKeys.length === 0) return;
  const scope = turnKeys === 'all' ? '1 = 1' : 'turn_key IN (:...turnKeys)';
  const params = { turnKeys: turnKeys === 'all' ? [] : turnKeys };
  const sum = (expression: string) =>
    `COALESCE((SELECT SUM(${expression}) FROM agent_exchanges e WHERE e.turn_key = backlog_turns.turn_key), 0)`;
  await write(
    manager,
    `UPDATE backlog_turns SET
       usd = ${sum('e.own_usd')},
       tokens_in = ${sum('e.input_tokens + e.cache_read_tokens + e.cache_write_tokens')},
       tokens_out = ${sum('e.output_tokens')}
     WHERE ${scope}`,
    params,
  );
  await write(manager, `UPDATE agent_exchanges SET kept = 1 WHERE turn_key IS NOT NULL AND ${scope}`, params);
}
