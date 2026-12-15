import type { FindOptionsWhere, Repository } from 'typeorm';
import type { RunEntity } from '../../entities';

/** How much of a run's prompt a list keeps: its brief head. */
const BRIEF_HEAD_LENGTH = 1000;

/** A run row without its prompt: what a list reads of a run. */
export type RunRow = Omit<RunEntity, 'prompt'>;

/** A run row as the run list reads it: every column except the prompt, and the first part of the prompt. */
export type ListedRun = RunRow & { briefHead: string | null };

/**
 * The runs that match `where`, newest first, with every column but the prompt and the head of the prompt cut in SQL,
 * so a long brief never leaves the database. An array of filters matches a run that fits any of them.
 */
export async function listedRuns(
  runs: Repository<RunEntity>,
  where?: FindOptionsWhere<RunEntity> | FindOptionsWhere<RunEntity>[],
): Promise<ListedRun[]> {
  const columns = runs.metadata.columns.filter((column) => column.propertyName !== 'prompt');
  const query = runs
    .createQueryBuilder('run')
    .select(columns.map((column) => `run.${column.propertyName}`))
    .addSelect(`substr(run.prompt, 1, ${BRIEF_HEAD_LENGTH})`, 'brief_head')
    .orderBy('run.createdAt', 'DESC')
    .addOrderBy('run.id', 'DESC');
  if (where) {
    query.where(where);
  }
  const { entities, raw } = await query.getRawAndEntities<{ brief_head: string | null }>();
  return entities.map((entity, at) => {
    const { prompt: _omitted, ...row } = entity;
    return { ...row, briefHead: raw[at]?.brief_head ?? null };
  });
}
