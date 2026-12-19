import type { EntityManager } from 'typeorm';
import { BacklogEntity } from '../backlog.entities';

/**
 * Moves the backlog's `changedAt` to `at` when `at` is later. A run with no backlog changes nothing.
 * It runs in the caller's manager, so it is in the same transaction as the write that moved the time.
 */
export async function touchBacklog(
  manager: EntityManager,
  backlogId: number | null | undefined,
  at: string,
): Promise<void> {
  if (backlogId === null || backlogId === undefined) return;
  await manager
    .createQueryBuilder()
    .update(BacklogEntity)
    .set({ changedAt: at })
    .where('id = :backlogId AND (changed_at IS NULL OR changed_at < :at)', { backlogId, at })
    .execute();
}

/** Sets the backlog's `lastMessageAt` to `at` when `at` is later; it does not move `changedAt`. */
export async function noteMessage(manager: EntityManager, backlogId: number, at: string): Promise<void> {
  await manager
    .createQueryBuilder()
    .update(BacklogEntity)
    .set({ lastMessageAt: at })
    .where('id = :backlogId AND (last_message_at IS NULL OR last_message_at < :at)', { backlogId, at })
    .execute();
}
