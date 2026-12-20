import type { VisitView } from '../../../contract/api';
import type { StepEventLog } from '../../../history/documents/step-event.log';

/** A wait before a visit is looked into from this long on. */
const WAITED_MS = 30_000;

/** The slowest server command of the wait before a visit, when the wait was long enough to be read. */
export async function slowestPrepared(
  events: Pick<StepEventLog, 'slowestBefore'>,
  runId: number,
  attemptId: string | null,
  preparedMs: number | null | undefined,
): Promise<Pick<VisitView, 'slowestPrepared'>> {
  if (!attemptId || !preparedMs || preparedMs <= WAITED_MS) {
    return {};
  }
  const slowest = await events.slowestBefore(runId, attemptId, preparedMs);
  return slowest ? { slowestPrepared: slowest } : {};
}
