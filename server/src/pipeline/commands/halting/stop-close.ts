import type { Clock } from '../../../core/clock';
import type { RunEntity } from '../../../history/entities';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import { writeRunState } from '../../../history/run-state';
import type { StateReason } from '../../../contract/states/run-state';
import { REASON } from '../../../contract/states/run-state';
import { stoppedWords } from '../../../contract/states/state-words';
import { neverStarted } from '../../../steps/shared/subtasks/subtask-status';

/** The kill reason a Stop leaves on the visit it ends. */
const STOP_KILL_REASON = 'stop';

/** The reason a Stop stores: who stopped the run, a person's login or a planner, is kept when it is known. */
export function stoppedReason(by?: string): StateReason {
  return { code: REASON.stopped, message: stoppedWords(by), ...(by ? { by } : {}) };
}

/**
 * A Stop reaches a run whose step runs or waits for a place, and a run that waits on anything after a start took it.
 * It does not reach a run that ended (done, waiting on its merge, failed, stopped), and it does not reach a run that no
 * start has taken yet, such as a planned backlog task or a part its epic has not launched: that run starts only
 * through its owner's start.
 */
export async function stopReaches(run: RunEntity, visits: Pick<VisitRepository, 'latestVisits'>): Promise<boolean> {
  if (run.status === 'running') return true;
  if (run.status !== 'waiting') return false;
  if (run.currentStep !== 'requirements') return true;
  return !neverStarted(run, (await visits.latestVisits([run.id])).has(run.id));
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
    at: now,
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
