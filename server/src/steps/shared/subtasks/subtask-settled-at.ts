import { parseSubtasks, settled, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';

/** The document read the settle times of tasks take. */
type SettledAtReads = Pick<DocumentRepository, 'revisionsOfKind'>;

/**
 * The ISO time each of the tasks of the parent was merged or skipped, or null when it is not settled or the time is not
 * known. It is the first stored task list that holds the task as settled: the parent writes it at the merge, so the time
 * does not wait for the host to answer about the run. The stored versions are read once for all the tasks, and the last
 * one is the current list.
 */
export async function settledAt(
  documents: SettledAtReads,
  parent: RunEntity,
  taskIds: readonly string[],
): Promise<Map<string, string | null>> {
  const times = new Map<string, string | null>(taskIds.map((id) => [id, null]));
  if (taskIds.length === 0) return times;
  const lists = (await documents.revisionsOfKind(parent.id, SUBTASKS_KIND)).map((item) => ({
    createdAt: item.createdAt,
    tasks: parseSubtasks(item.body),
  }));
  const current = lists.at(-1)?.tasks ?? [];
  for (const id of taskIds) {
    const task = current.find((item) => item.id === id);
    if (!task || !settled(task)) continue;
    const first = lists.find((list) => list.tasks.some((item) => item.id === id && item.status === task.status));
    times.set(id, first?.createdAt ?? null);
  }
  return times;
}
