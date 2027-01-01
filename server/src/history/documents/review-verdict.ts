import type { EntityManager } from 'typeorm';
import { STORED_REVIEWERS } from '../../contract/steps/steps';

/** The decision line of a rendered review, as the board reads it: after any backticks, asterisks or spaces. */
const RENDERED_DECISION = '(^|\\n)[`*[:space:]]*decision:[[:space:]]*(ok|return)\\y';

/** The decision a stored review result names. */
const RESULT_DECISION = '"decision"[[:space:]]*:[[:space:]]*"(ok|return)"';

/**
 * The one definition of a stored verdict, as a SQL query of the ids of the runs that have one: the run's newest review
 * report is not blank, or a reviewer has a stored decision, ok or return, in its review result or in its rendered
 * review. `names` is the SQL of the reviewer names, a text array, and `only` a condition on `d.run_id` that narrows every
 * read of the documents, so a single run is read by its document index and a whole table in one pass. It is the
 * condition the report card counts.
 */
export function verdictRunsSql(names: string, only = 'TRUE'): string {
  return `SELECT newest.run_id FROM (
      SELECT DISTINCT ON (d.run_id) d.run_id, d.body FROM documents d
      WHERE d.kind = 'review_report' AND ${only} ORDER BY d.run_id, d.id DESC
    ) newest WHERE newest.body ~ '\\S'
    UNION
    SELECT d.run_id FROM documents d
    WHERE d.kind IN (SELECT 'review_' || n.name || '_result' FROM unnest(${names}) AS n(name))
      AND d.body ~ '${RESULT_DECISION}' AND ${only}
    UNION
    SELECT d.run_id FROM documents d
    WHERE d.kind IN (SELECT 'review_' || n.name FROM unnest(${names}) AS n(name))
      AND d.body ~* '${RENDERED_DECISION}' AND ${only}`;
}

/** Whether the run has a stored verdict: one read by the run's document index. */
export async function hasReviewVerdict(manager: EntityManager, runId: number): Promise<boolean> {
  const rows: { verdict: boolean }[] = await manager.query(
    `SELECT EXISTS (${verdictRunsSql('$2::text[]', 'd.run_id = $1::integer')}) AS verdict`,
    [runId, STORED_REVIEWERS],
  );
  return rows[0]?.verdict === true;
}
