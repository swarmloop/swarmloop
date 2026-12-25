import type { VisitView } from '../../../contract/api';
import type { StepEventLog } from '../../../history/documents/step-event.log';

/** A wait before a visit is looked into from this long on. */
const WAITED_MS = 30_000;

/** Whether a wait is long enough to look into what the run waited for. */
function isLongWait(preparedMs: number | null | undefined): preparedMs is number {
  return !!preparedMs && preparedMs > WAITED_MS;
}

/** The slowest server command of the wait before a visit, when the wait was long enough to be read. */
export async function slowestPrepared(
  events: Pick<StepEventLog, 'slowestBefore'>,
  runId: number,
  attemptId: string | null,
  preparedMs: number | null | undefined,
): Promise<Pick<VisitView, 'slowestPrepared'>> {
  if (!attemptId || !isLongWait(preparedMs)) {
    return {};
  }
  const [slowest] = await events.slowestBefore(runId, [{ attemptId, waitedMs: preparedMs }]);
  return slowest ? { slowestPrepared: slowest } : {};
}

/** The visits with the slowest server command of each long wait before them, read for all of them at once. */
export async function withSlowestPrepared(
  events: Pick<StepEventLog, 'slowestBefore'>,
  runId: number,
  visits: VisitView[],
): Promise<VisitView[]> {
  const long = visits.filter((visit) => visit.attemptId && isLongWait(visit.preparedMs));
  const slowest = await events.slowestBefore(
    runId,
    long.map((visit) => ({ attemptId: visit.attemptId as string, waitedMs: visit.preparedMs as number })),
  );
  const found = new Map(long.map((visit, index) => [visit, slowest[index]] as const));
  return visits.map((visit) => {
    const command = found.get(visit);
    return command ? { ...visit, slowestPrepared: command } : visit;
  });
}
