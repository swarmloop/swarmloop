import type { EntityManager } from 'typeorm';
import { DocumentEntity, RunEntity } from '../../entities';

/** The latest document of one kind of a run, by the run's key. */
export interface PassDocument {
  key: string;
  kind: string;
  body: string;
}

/**
 * The latest document of each of the kinds of each of the runs, with the run's key, in one statement whatever the
 * number of runs and kinds; none for an empty list. A run with no document of a kind has no entry for it.
 */
export async function passDocuments(
  manager: EntityManager,
  runIds: readonly number[],
  kinds: readonly string[],
): Promise<PassDocument[]> {
  if (runIds.length === 0 || kinds.length === 0) return [];
  return manager
    .createQueryBuilder(DocumentEntity, 'document')
    .innerJoin(RunEntity, 'run', 'run.id = document.runId')
    .distinctOn(['run.key', 'document.kind'])
    .select('run.key', 'key')
    .addSelect('document.kind', 'kind')
    .addSelect('document.body', 'body')
    .where('document.runId IN (:...runIds) AND document.kind IN (:...kinds)', {
      runIds: [...runIds],
      kinds: [...kinds],
    })
    .orderBy('run.key')
    .addOrderBy('document.kind')
    .addOrderBy('document.id', 'DESC')
    .getRawMany<PassDocument>();
}
