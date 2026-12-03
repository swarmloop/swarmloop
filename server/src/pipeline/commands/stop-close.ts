import type { Clock } from '../../core/clock';
import type { RunEntity } from '../../history/entities';
import type { VisitRepository } from '../../history/visits/visit.repository';
import { writeRunState } from '../../history/run-state';
import type { StateReason } from '../../contract/states/run-state';
import { REASON } from '../../contract/states/run-state';
import { stoppedWords } from '../../contract/states/state-words';

/** The kill reason a Stop leaves on the visit it ends. */
const STOP_KILL_REASON = 'stop';

/** The reason a Stop stores: who stopped the run, a person's login or a planner, is kept when it is known. */
export function stoppedReason(by?: string): StateReason {
  return { code: REASON.stopped, message: stoppedWords(by), ...(by ? { by } : {}) };
}

/**
 * Closes the active attempt of a stopped run as a killed visit and stores the run stopped in one finalize.
 * A late finalize of the same attempt finds it changed and stores nothing.
 */
export async function closeStopped(visits: VisitRepository, clock: Clock, run: RunEntity, by?: string): Promise<void> {
  const now = clock.iso();
  writeRunState(run, {
    status: 'stopped',
    ownerPid: null,
    reason: stoppedReason(by),
  });
  await visits.finalize(run.activeAttempt, run, {
    step: run.currentStep,
    model: null,
    mode: null,
    startedAt: run.stepStartedAt ?? now,
    finishedAt: now,
    durationMs: stepElapsed(run.stepStartedAt, clock.now()),
    status: 'killed',
    exitCode: 1,
    killReason: STOP_KILL_REASON,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    samples: [],
    httpCalls: [],
    document: null,
    documents: [],
    resumed: false,
  });
}

export function stepElapsed(startedAt: string | null, now: number): number {
  if (!startedAt) return 0;
  const started = Date.parse(startedAt);
  return Number.isFinite(started) ? Math.max(0, now - started) : 0;
}
