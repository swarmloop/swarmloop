import type { Repository } from 'typeorm';
import { parseSubtasks, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../documents/document.repository';
import type { RunEntity } from '../run.entity';

/** The subtasks of a run, in the task order of its `subtasks` document. */
export async function children(
  runs: Repository<RunEntity>,
  documentRepository: DocumentRepository,
  run: RunEntity,
): Promise<RunEntity[]> {
  const rows = await runs.find({ where: { parentRunId: run.id } });
  const order = parseSubtasks(await documentRepository.latestBody(run.key, SUBTASKS_KIND)).map((task) => task.id);
  const place = (row: RunEntity) => {
    const index = order.indexOf(row.taskId ?? '');
    return index === -1 ? order.length : index;
  };
  return rows.sort((a, b) => place(a) - place(b) || a.id - b.id);
}
