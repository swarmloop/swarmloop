import { stateWord } from '../states/state-words';
import type { RunState, StateReason } from '../states/run-state';
import { heldByPlanner, waitsOnMerge } from '../states/waits';

/**
 * A rough estimate of how long a run still needs: the time left and when it should be done (UTC, ISO 8601).
 * One with no time says why: `person` waits for a person, `held` waits for the planner that holds it, `longer` has run
 * longer than every earlier run in its step.
 */
export type RunEta =
  { leftMs: number; doneAt: string } | { leftMs: null; doneAt: null; why: 'person' | 'held' | 'longer' };

/** The estimate of a run that waits for a person: it has no time left to give. */
export const WAITS_FOR_YOU: RunEta = { leftMs: null, doneAt: null, why: 'person' };

/** The estimate of a run that its planner holds: it has no time left to give. */
export const HELD_BY_PLANNER: RunEta = { leftMs: null, doneAt: null, why: 'held' };

/** The estimate of a run that has run longer than every earlier run in its step: it has no time left to give. */
export const TAKES_LONGER: RunEta = { leftMs: null, doneAt: null, why: 'longer' };

/** The least time an estimate shows. */
export const ETA_MIN_MS = 60_000;

/** A stored estimate as of `now`: a timed one counts down to its `doneAt`, never below 0; any other is returned as it is. */
export function etaAt(eta: RunEta, now: number): RunEta {
  if (eta.doneAt === null) {
    return eta;
  }
  return { leftMs: Math.max(0, Date.parse(eta.doneAt) - now), doneAt: eta.doneAt };
}

/** A run that does not split, an epic parent, or a subtask: each keeps its own step numbers. */
export type RunKind = 'plain' | 'epic' | 'subtask';

/**
 * `held`: its planner holds it. `person`: waits for a person, or is stopped. `timed`: waits for a next try. `working`:
 * moves by itself. `ended`: nothing is left.
 */
export type EtaPhase = 'held' | 'person' | 'timed' | 'working' | 'ended';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** When the next automatic try happens, or null when the reason has none. */
export function nextTryAt(reason: StateReason | null | undefined): string | null {
  return reason?.retryAt ?? reason?.limit?.resumesAt ?? null;
}

/** Which kind of time a run in this state is in; read from the planner's holds and the state words. */
export function etaPhase(state: RunState, reason: StateReason | null | undefined): EtaPhase {
  if (state === 'done' || waitsOnMerge(state, reason)) {
    return 'ended';
  }
  if (heldByPlanner(state, reason)) {
    return 'held';
  }
  const tone = stateWord(state, reason ?? null, {}, (iso) => iso).tone;
  if (tone !== 'working') {
    return 'person';
  }
  return nextTryAt(reason) === null ? 'working' : 'timed';
}

function roundedLeft(leftMs: number): string {
  const ms = Math.max(leftMs, ETA_MIN_MS);
  if (ms < HOUR_MS) {
    return `${Math.max(5, Math.round(ms / (5 * MINUTE_MS)) * 5)}m`;
  }
  const minutes = Math.round(ms / (15 * MINUTE_MS)) * 15;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** The words of an estimate with no time, by why it has none. */
const NO_TIME_WORDS: Readonly<Record<'person' | 'held' | 'longer', { text: string; tip: string }>> = {
  person: { text: 'waits for you', tip: '' },
  held: { text: 'with its planner', tip: '' },
  longer: {
    text: 'takes longer than usual',
    tip: 'it has run longer than every earlier run in this step · rough estimate',
  },
};

/**
 * The words of an estimate counted down to `now`, its tooltip and the time left to show (null when there is none).
 * An estimate with no time says why it has none; a timed one at or past its `doneAt` says it takes longer than usual.
 */
export function etaWords(
  eta: RunEta,
  now: number,
  time: (iso: string) => string,
): { text: string; tip: string; leftMs: number | null } {
  const counted = etaAt(eta, now);
  if (counted.leftMs === null) {
    return { ...NO_TIME_WORDS[counted.why], leftMs: null };
  }
  if (counted.leftMs === 0) {
    return { ...NO_TIME_WORDS.longer, leftMs: null };
  }
  return {
    text: `~${roundedLeft(counted.leftMs)} left`,
    tip: `done around ${time(counted.doneAt)} · rough estimate`,
    leftMs: counted.leftMs,
  };
}
