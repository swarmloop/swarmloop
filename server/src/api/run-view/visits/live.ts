import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { LaunchView, VisitView } from '../../../contract/api';
import type { LiveSample } from '../../../contract/views/live';
import type { LogEventReader } from '../../../contract/readable-log/events';
import { liveVisitKey } from '../../../contract/steps/visit-key';
import { textSize } from '../../run-queries/log';
import { visitLogMessages } from './documents';
import { slowestPrepared } from './prepared-wait';

/** What the run waited between the end of the visit before and this attempt's first event, as the stored visit records it. Null when either is not known yet. */
async function waitBefore(
  events: Pick<StepEventLog, 'startedAt'>,
  runId: number,
  attemptId: string | null,
  previousFinishedAt: string | null,
): Promise<number | null> {
  const first = attemptId && previousFinishedAt ? await events.startedAt(runId, attemptId) : null;
  return first && previousFinishedAt ? Math.max(0, Date.parse(first) - Date.parse(previousFinishedAt)) : null;
}

/**
 * The visit of a step that runs now. Its log holds only the note that nothing is stored yet: what the agent has
 * stored is read by the paged transcript, never here, so this answer does not grow with the attempt.
 */
export async function liveVisit(
  events: Pick<StepEventLog, 'launchState' | 'openCommand' | 'slowestBefore' | 'startedAt'>,
  runId: number,
  read: LogEventReader,
  step: string,
  attemptId: string | null,
  previousAttempt: number,
  startedAt: string,
  now: number,
  samples: LiveSample[] = [],
  previousFinishedAt: string | null = null,
): Promise<VisitView> {
  const stored = attemptId !== null && (await events.launchState(runId, step, attemptId)) !== 'none';
  const body = stored ? '' : 'waiting for output\n';
  const documents = [{ kind: 'log', attempt: previousAttempt + 1, body, createdAt: new Date(now).toISOString() }];
  const open = attemptId === null ? null : await events.openCommand(runId, step, attemptId);
  const started = Date.parse(startedAt);
  const preparedMs = await waitBefore(events, runId, attemptId, previousFinishedAt);
  return {
    id: -1,
    key: liveVisitKey(step, previousAttempt + 1),
    attempt: previousAttempt + 1,
    status: 'running',
    model: null,
    mode: null,
    durationMs: Number.isFinite(started) ? Math.max(0, now - started) : 0,
    ...(preparedMs === null ? {} : { preparedMs }),
    ...(open ? { now: open } : {}),
    ...(await slowestPrepared(events, runId, attemptId, preparedMs)),
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    cpuAvg: 0,
    cpuPeak: 0,
    memAvg: 0,
    memPeak: 0,
    killReason: null,
    decision: null,
    attemptId,
    ...textSize(body),
    documents,
    logMessages: visitLogMessages(documents, read),
    exchanges: [],
    samples,
  };
}

export function launchView(row: { phases: string; fromStep: string | null; createdAt: string }): LaunchView {
  let phases: string[] = [];
  try {
    const parsed = JSON.parse(row.phases) as unknown;
    phases = Array.isArray(parsed)
      ? [
          ...new Set(
            parsed
              .filter((item): item is string => typeof item === 'string')
              .map((item) => (item === 'merge-request' ? 'ci' : item)),
          ),
        ]
      : [];
  } catch {
    phases = [];
  }
  return { phases, fromStep: row.fromStep, createdAt: row.createdAt };
}
