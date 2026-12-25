import { In, type FindOptionsSelect, type FindOptionsWhere, type Repository } from 'typeorm';
import type { RunEntity } from '../../entities';
import type { TaskStateRow } from '../run-state-sql';

/** The most keys one read names: SQLite binds a limited number of variables in a statement. */
const KEY_CHUNK = 500;

/**
 * The runs that match `where`, newest first; an array of filters matches a run that fits any of them. With `select`
 * only those columns are read, and the caller uses no other.
 */
export async function listRuns(
  runs: Repository<RunEntity>,
  where?: FindOptionsWhere<RunEntity> | FindOptionsWhere<RunEntity>[],
  select?: FindOptionsSelect<RunEntity>,
): Promise<RunEntity[]> {
  return runs.find({ where, select, order: { createdAt: 'DESC', id: 'DESC' } });
}

/** The runs with these keys, newest first within each chunk of keys. Reads in chunks, so a long list stays under the bound-variable limit. */
export async function listByKeys(runs: Repository<RunEntity>, keys: readonly string[]): Promise<RunEntity[]> {
  const found: RunEntity[] = [];
  for (let at = 0; at < keys.length; at += KEY_CHUNK) {
    found.push(...(await listRuns(runs, { key: In(keys.slice(at, at + KEY_CHUNK)) })));
  }
  return found;
}

/** What a task chip shows of a run: who it is and the columns that tell the status of its task. */
export type TaskStateChipRow = Pick<RunEntity, 'id' | 'key' | 'taskId'> & TaskStateRow;

/** The runs with these ids, in the order of `ids`, with only the columns a task chip shows, read in one statement. */
export async function taskStateRows(runs: Repository<RunEntity>, ids: readonly number[]): Promise<TaskStateChipRow[]> {
  if (ids.length === 0) {
    return [];
  }
  const found = await runs.find({
    where: { id: In([...ids]) },
    select: {
      id: true,
      key: true,
      taskId: true,
      status: true,
      taskStatus: true,
      state: true,
      stateReason: true,
      mergeOutcome: true,
      currentStep: true,
    },
  });
  const byId = new Map(found.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
