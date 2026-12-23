import type { EntityManager, ObjectLiteral, Repository } from 'typeorm';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RunEntity } from '../entities';
import { addOutcomeChange, OUTCOME_COLUMNS, type OutcomeColumns } from '../kept-figures/run-outcome';

/**
 * Writes `changed` and `extra` to the row with this id, on the condition that each changed column still holds the
 * value `readOf` gives for it. A value is compared in its stored form, so null, a boolean and a JSON column match
 * the way the database holds them. Returns whether a row was written.
 */
export async function conditionalUpdate<T extends ObjectLiteral>(
  repository: Repository<T>,
  id: number,
  changed: Partial<T>,
  readOf: (column: string) => unknown,
  extra: Partial<T> = {},
): Promise<boolean> {
  const { metadata } = repository;
  const driver = repository.manager.connection.driver;
  const conditions = ['id = :id'];
  const parameters: Record<string, unknown> = { id };
  Object.keys(changed).forEach((property, index) => {
    const column = metadata.findColumnWithPropertyName(property);
    if (!column) {
      throw new SwarmloopError(`${metadata.name} has no column ${property}`);
    }
    conditions.push(`${column.databaseName} IS NOT DISTINCT FROM :read${index}`);
    parameters[`read${index}`] = driver.preparePersistentValue(readOf(property), column);
  });
  const result = await repository
    .createQueryBuilder()
    .update()
    .set({ ...changed, ...extra })
    .where(conditions.join(' AND '), parameters)
    .execute();
  return Boolean(result.affected);
}

/**
 * `conditionalUpdate` of a run row, which also adds the outcome figures in the same transaction when the write moves
 * the run's outcome: the columns that moved are what `readOf` gave for them.
 */
export async function conditionalRunUpdate(
  manager: EntityManager,
  run: RunEntity,
  changed: Partial<RunEntity>,
  readOf: (column: string) => unknown,
  extra: Partial<RunEntity> = {},
): Promise<boolean> {
  if (!(await conditionalUpdate(manager.getRepository(RunEntity), run.id, changed, readOf, extra))) return false;
  const moved = OUTCOME_COLUMNS.filter((column) => column in changed);
  if (moved.length > 0) {
    const before = Object.fromEntries(moved.map((column) => [column, readOf(column)])) as Partial<OutcomeColumns>;
    await addOutcomeChange(manager, run.id, before);
  }
  return true;
}
