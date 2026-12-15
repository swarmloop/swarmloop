import { In, type Repository } from 'typeorm';
import type { RunEntity } from '../run.entity';
import { SUBTASK_LINE_COLUMNS, type SubtaskLine } from './line';
import type { SubtaskOrders } from './subtask-orders';

/**
 * The subtask lines of each of the epics, read in one statement, each epic's in the task order of its latest
 * `subtasks` document (kept by SubtaskOrders), then by id. A subtask the document does not list goes last.
 */
export async function children(
  runs: Repository<RunEntity>,
  subtaskOrders: SubtaskOrders,
  epicIds: readonly number[],
): Promise<Map<number, SubtaskLine[]>> {
  const grouped = new Map<number, SubtaskLine[]>(epicIds.map((id) => [id, []]));
  if (epicIds.length === 0) {
    return grouped;
  }
  const rows: SubtaskLine[] = await runs.find({
    select: [...SUBTASK_LINE_COLUMNS],
    where: { parentRunId: In([...epicIds]) },
  });
  const orders = await subtaskOrders.orderOf(epicIds);
  for (const row of rows) {
    grouped.get(row.parentRunId ?? 0)?.push(row);
  }
  for (const [epicId, lines] of grouped) {
    const order = orders.get(epicId) ?? [];
    const place = (line: SubtaskLine) => {
      const index = order.indexOf(line.taskId ?? '');
      return index === -1 ? order.length : index;
    };
    lines.sort((a, b) => place(a) - place(b) || a.id - b.id);
  }
  return grouped;
}

/** The subtask lines of one epic, in the same order. */
export async function childLines(
  runs: Repository<RunEntity>,
  subtaskOrders: SubtaskOrders,
  epic: Pick<RunEntity, 'id'>,
): Promise<SubtaskLine[]> {
  return (await children(runs, subtaskOrders, [epic.id])).get(epic.id) ?? [];
}
