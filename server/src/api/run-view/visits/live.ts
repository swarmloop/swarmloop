import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { HistoryView, LaunchView, VisitView } from '../../../contract/api';
import type { LoopEventEntity } from '../../../history/entities';
import { readLoopDetail } from '../../../history/visits/loop-detail';
import type { LiveSample } from '../../../contract/views/live';
import { liveVisitKey } from '../../../contract/steps/visit-key';
import { textSize } from '../../run-queries/log';

/**
 * The visit of a step that runs now. Its log holds only the note that nothing is stored yet: what the agent has
 * stored is read by the paged transcript, never here, so this answer does not grow with the attempt.
 */
export async function liveVisit(
  events: Pick<StepEventLog, 'launchState'>,
  runId: number,
  step: string,
  attemptId: string | null,
  previousAttempt: number,
  startedAt: string,
  now: number,
  samples: LiveSample[] = [],
): Promise<VisitView> {
  const stored = attemptId !== null && (await events.launchState(runId, step, attemptId)) !== 'none';
  const body = stored ? '' : 'waiting for output\n';
  const started = Date.parse(startedAt);
  return {
    id: -1,
    key: liveVisitKey(step, previousAttempt + 1),
    attempt: previousAttempt + 1,
    status: 'running',
    model: null,
    mode: null,
    durationMs: Number.isFinite(started) ? Math.max(0, now - started) : 0,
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
    documents: [
      {
        kind: 'log',
        attempt: previousAttempt + 1,
        body,
        createdAt: new Date(now).toISOString(),
      },
    ],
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

/** A return of the history; `ciOnly` only when CI failed where the checks had passed. */
export function loopView(loop: LoopEventEntity): HistoryView['loops'][number] {
  const { counter, attempt, reason, createdAt } = loop;
  return {
    counter,
    attempt,
    reason,
    ...(readLoopDetail(loop.detail).ciOnly ? { ciOnly: true as const } : {}),
    createdAt,
  };
}
