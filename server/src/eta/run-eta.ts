import { HELD_BY_PLANNER, TAKES_LONGER, WAITS_FOR_YOU, etaPhase, nextTryAt } from '../contract/views/eta';
import type { RunEta } from '../contract/views/eta';
import type { EtaTable, LiveRun } from './eta.types';
import { STEPS } from '../contract/steps/steps';
import { median } from './median';
import { SEED_RUN_MS, seedFor } from './seed';
import { workingMs } from './working-time';

/** The estimate for a time left, with the time it should be done. */
export function etaAfter(leftMs: number, now: string): RunEta {
  return { leftMs, doneAt: new Date(Date.parse(now) + leftMs).toISOString() };
}

/** One visit of a step while the server has no history of it: a share of the seed of a whole run. */
const SEED_VISIT_MS = SEED_RUN_MS / STEPS.length;

/** What the earlier runs still needed once they had spent `spentMs` in the step: the median over the longer samples; null when none is longer. */
export function leftAfter(samples: readonly number[], spentMs: number): number | null {
  return median(samples.filter((sample) => sample > spentMs).map((sample) => sample - spentMs));
}

/** The time the steps of an open relaunch take: one visit each, less what the current one has already used; null once it is used up. */
function relaunchLeft(run: LiveRun, steps: readonly string[], table: EtaTable, now: string): number | null {
  const visits = table[run.kind].visits;
  const total = steps.reduce((sum, step) => sum + (visits[step] ?? SEED_VISIT_MS), 0);
  const spent = run.stepStartedAt && steps.includes(run.currentStep) ? workingMs(run.stepStartedAt, now, run.waits) : 0;
  return total > spent ? total - spent : null;
}

/** The samples of the run's current step, or its seed as the one sample while there is no history of the step. */
function samplesOf(run: LiveRun, table: EtaTable): readonly number[] {
  return table[run.kind].steps[run.currentStep] ?? [seedFor(run.currentStep)];
}

/** The working time of the run since its first entry into its current step, measured as the samples are. */
function spentInStep(run: LiveRun, now: string): number {
  return run.stepEnteredAt ? workingMs(run.stepEnteredAt, now, run.waits) : 0;
}

/** The time from the current step to the end of the run, by the earlier runs that stayed in the step as long; null when none did. */
function stepLeft(run: LiveRun, table: EtaTable, now: string): number | null {
  return leftAfter(samplesOf(run, table), spentInStep(run, now));
}

/**
 * The estimate of a run: `undefined` when it has ended, `HELD_BY_PLANNER` when its planner holds it, `WAITS_FOR_YOU` when
 * it waits for a person, `TAKES_LONGER` when no earlier run took as long.
 */
export function runEta(run: LiveRun, table: EtaTable, now: string): RunEta | undefined {
  const phase = etaPhase(run.state, run.reason);
  if (phase === 'ended') {
    return undefined;
  }
  if (phase === 'held') {
    return HELD_BY_PLANNER;
  }
  if (phase === 'person') {
    return WAITS_FOR_YOU;
  }
  let left = run.relaunch ? relaunchLeft(run, run.relaunch, table, now) : stepLeft(run, table, now);
  if (left === null) {
    return TAKES_LONGER;
  }
  const retryAt = nextTryAt(run.reason);
  if (phase === 'timed' && retryAt !== null) {
    left += Math.max(0, Date.parse(retryAt) - Date.parse(now));
  }
  return etaAfter(left, now);
}

/** The time until the run's time in its step passes the next longer sample; null when no sample is longer. */
function nextSampleIn(run: LiveRun, table: EtaTable, now: string): number | null {
  const spent = spentInStep(run, now);
  const longer = samplesOf(run, table).filter((sample) => sample > spent);
  return longer.length === 0 ? null : Math.min(...longer) - spent;
}

/**
 * When the estimate of a working run next changes by itself: when its time in the step passes the next longer sample,
 * or, for a relaunch, when its time is used up. Null when it has no such moment: it waits, or it has no sample left to pass.
 */
export function recheckAt(run: LiveRun, table: EtaTable, now: string): string | null {
  if (etaPhase(run.state, run.reason) !== 'working') {
    return null;
  }
  const wait = run.relaunch ? relaunchLeft(run, run.relaunch, table, now) : nextSampleIn(run, table, now);
  return wait === null ? null : new Date(Date.parse(now) + wait).toISOString();
}
