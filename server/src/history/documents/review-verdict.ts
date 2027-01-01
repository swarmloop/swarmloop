import type { EntityManager } from 'typeorm';
import { STORED_REVIEWERS } from '../../contract/steps/steps';

/** The decision line of a rendered review, as the board reads it: after any backticks, asterisks or spaces. */
const RENDERED_DECISION = '(^|\\n)[`*[:space:]]*decision:[[:space:]]*(ok|return)\\y';

/** The decision a stored review result names. */
const RESULT_DECISION = '"decision"[[:space:]]*:[[:space:]]*"(ok|return)"';

/**
 * The one definition of a stored verdict, as a SQL condition: the run's newest review report is not blank, or a reviewer
 * has a stored decision, ok or return, in its review result or in its rendered review. `run` is the SQL of the run's id
 * and `names` the SQL of the reviewer names, a text array. It is the condition the report card counts.
 */
export function reviewVerdictSql(run: string, names: string): string {
  return `(
    COALESCE((SELECT d.body FROM documents d WHERE d.run_id = ${run} AND d.kind = 'review_report'
      ORDER BY d.id DESC LIMIT 1) ~ '\\S', FALSE)
    OR EXISTS (SELECT 1 FROM unnest(${names}) AS n(name) JOIN documents d
      ON d.run_id = ${run} AND d.kind = 'review_' || n.name || '_result' AND d.body ~ '${RESULT_DECISION}')
    OR EXISTS (SELECT 1 FROM unnest(${names}) AS n(name) JOIN documents d
      ON d.run_id = ${run} AND d.kind = 'review_' || n.name AND d.body ~* '${RENDERED_DECISION}')
  )`;
}

/** Whether the run has a stored verdict: one read by the run's document index. */
export async function hasReviewVerdict(manager: EntityManager, runId: number): Promise<boolean> {
  const rows: { verdict: boolean }[] = await manager.query(
    `SELECT ${reviewVerdictSql('$1::integer', '$2::text[]')} AS verdict`,
    [runId, STORED_REVIEWERS],
  );
  return rows[0]?.verdict === true;
}
