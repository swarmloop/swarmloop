import type { EntityManager } from 'typeorm';
import { rows, write } from '../../database/raw-query';

/**
 * The one writer of a backlog's message total: it adds `by` (a message added is 1, one removed is -1) to the total, in the
 * caller's transaction, so the total is the count of the messages the same transaction leaves.
 */
export async function changeMessageTotal(manager: EntityManager, backlogId: number, by: number): Promise<void> {
  await write(
    manager,
    `INSERT INTO backlog_message_totals (backlog_id, total) VALUES (:backlogId, :by)
       ON CONFLICT (backlog_id) DO UPDATE SET total = backlog_message_totals.total + :by`,
    { backlogId, by },
  );
}

/** How many messages the backlog's chat holds, from the kept total: none when it never had one. */
export async function messageTotalOf(manager: EntityManager, backlogId: number): Promise<number> {
  const [row] = await rows<{ total: number }>(
    manager,
    'SELECT total FROM backlog_message_totals WHERE backlog_id = :backlogId',
    { backlogId },
  );
  return row ? Number(row.total) : 0;
}
