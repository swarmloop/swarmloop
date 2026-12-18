import type { LastPassFailure } from '../../contract/views/run-summary';
import { jsonObject, jsonText } from '../database/sql-dialect';

/** The stored text of a run's last failed pass; null when unset or not readable. */
export function parsePassFailure(stored: string | null): LastPassFailure | null {
  if (stored === null) return null;
  try {
    const value = JSON.parse(stored) as Partial<LastPassFailure> | null;
    if (typeof value?.message !== 'string' || typeof value.errorId !== 'string' || typeof value.since !== 'string') {
      return null;
    }
    return { message: value.message, errorId: value.errorId, since: value.since };
  } catch {
    return null;
  }
}

/** The value of the column after a failure: the since of a failure already stored stays. */
export const SET_PASS_FAILURE = jsonObject([
  ['message', 'CAST(:message AS text)'],
  ['errorId', 'CAST(:errorId AS text)'],
  ['since', `COALESCE(${jsonText('last_pass_failure', 'since')}, CAST(:since AS text))`],
]);
