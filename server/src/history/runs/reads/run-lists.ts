import { In, type FindOptionsWhere, type Repository } from 'typeorm';
import type { RunEntity } from '../../entities';

/** The most keys one read names: SQLite binds a limited number of variables in a statement. */
const KEY_CHUNK = 500;

/** The runs that match `where`, newest first; an array of filters matches a run that fits any of them. */
export async function listRuns(
  runs: Repository<RunEntity>,
  where?: FindOptionsWhere<RunEntity> | FindOptionsWhere<RunEntity>[],
): Promise<RunEntity[]> {
  return runs.find({ where, order: { createdAt: 'DESC', id: 'DESC' } });
}

/** The runs with these keys, newest first within each chunk of keys. Reads in chunks, so a long list stays under the bound-variable limit. */
export async function listByKeys(runs: Repository<RunEntity>, keys: readonly string[]): Promise<RunEntity[]> {
  const found: RunEntity[] = [];
  for (let at = 0; at < keys.length; at += KEY_CHUNK) {
    found.push(...(await listRuns(runs, { key: In(keys.slice(at, at + KEY_CHUNK)) })));
  }
  return found;
}
