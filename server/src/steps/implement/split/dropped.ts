import type { RunEntity } from '../../../history/entities';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { Subtask } from '../../../contract/steps/subtask';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { skippedByEpic } from '../../shared/subtasks/subtask-skip-reason';

/** What the sweep closes through: the one close of a skipped part, and the plan chats of the parts. */
export interface DroppedDeps {
  subtasks: Pick<SubtaskOps, 'closeSkipped'>;
  chat?: Pick<PlanChatStore, 'read'>;
}

/** The reason of the latest revision of a part's chat that dropped a task, or none when no revision did. */
async function droppedReason(chat: DroppedDeps['chat'], key: string): Promise<string | undefined> {
  if (!chat) return undefined;
  const { revisions } = await chat.read(key);
  return revisions.filter((revision) => revision.dropped.length > 0).at(-1)?.reason;
}

/** True for a part whose task the list no longer holds. */
const unlisted = (tasks: Subtask[]) => {
  const listed = new Set(tasks.map((task) => task.id));
  return (part: RunEntity): boolean => !listed.has(part.taskId ?? '');
};

/**
 * Closes each open part run among `parts` whose task the list no longer holds, with the planner's reason for the drop.
 * A done part is never touched. A close that did not take leaves the run open, and the next pass closes it again.
 */
export async function closeDropped(
  deps: DroppedDeps,
  parent: RunEntity,
  tasks: Subtask[],
  parts: RunEntity[],
): Promise<void> {
  const gone = unlisted(tasks);
  for (const part of parts) {
    if (part.status === 'done' || !gone(part)) continue;
    const reason = await droppedReason(deps.chat, part.key);
    await deps.subtasks.closeSkipped(parent, part, skippedByEpic(reason));
  }
}
