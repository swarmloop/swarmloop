import { In, type Repository } from 'typeorm';
import { parseSubtasks, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../documents/document.repository';
import type { RunEntity } from '../run.entity';
import { SUBTASK_LINE_COLUMNS, type SubtaskLine } from './line';

/**
 * The subtask lines of each of the epics, read in one statement, each epic's in the task order of its latest
 * `subtasks` document (read by the epic's id), then by id. A subtask the document does not list goes last.
 */
export async function children(
  runs: Repository<RunEntity>,
  documentRepository: DocumentRepository,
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
  const documents = await documentRepository.latestDocuments([...epicIds], [SUBTASKS_KIND]);
  const orders = new Map(
    documents.map((document) => [document.runId, parseSubtasks(document.body).map((task) => task.id)]),
  );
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
  documentRepository: DocumentRepository,
  epic: Pick<RunEntity, 'id'>,
): Promise<SubtaskLine[]> {
  return (await children(runs, documentRepository, [epic.id])).get(epic.id) ?? [];
}
