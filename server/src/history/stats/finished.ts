import { IsNull, Not } from 'typeorm';

/**
 * The one definition of a finished step row: a row with a finish time is a visit. Every read of `step_stats` outside the
 * status readers takes it, so an open row (a status with no visit) is never counted as a visit.
 */
export const FINISHED_ROW = { finishedAt: Not(IsNull()) };

/** The same definition as a SQL condition on a table or an alias. */
export function finishedSql(alias: string): string {
  return `${alias}.finished_at IS NOT NULL`;
}

/** The statuses of a visit that waited: `returned` is a visit that sent work back, `waiting` one that only waits. */
export const WAITING_STATUSES: readonly string[] = ['waiting', 'returned'];

/** Whether a status is a waiting one, whichever of the two words it holds. No decision tells them apart. */
export function isWaiting(status: string | null | undefined): boolean {
  return status !== null && status !== undefined && WAITING_STATUSES.includes(status);
}
