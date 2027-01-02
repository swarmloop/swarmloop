import { ERROR_CODES } from '../reasons/error-codes';
import { NEEDS_ANSWERS, REASON, type StateReason, type WaitOn } from '../reasons/reason-words';
import { isPlanned } from './planned';
import type { RunState } from './run-state';

/** What ends a wait: the one thing its wake rule looks at. */
type WaitEnd =
  | 'cooldown'
  | 'time'
  | 'docker'
  | 'disk'
  | 'connection'
  | 'spend'
  | 'place'
  | 'planner'
  | 'input'
  | 'main'
  | 'children'
  | 'merge'
  | 'backlog'
  | 'person';

interface Wait {
  on: WaitOn;
  end: WaitEnd;
}

const PERSON: Wait = { on: 'person', end: 'person' };
const HELD: Wait = { on: 'planner', end: 'person' };
const MERGE: Wait = { on: 'merge', end: 'merge' };

/** Every wait of a run, by the code of its reason. A code with no row here ends the run failed. */
export const WAITS: Readonly<Record<string, Wait>> = {
  // Outside swarmloop. cooldown: an agent of the run's role is free again (the cooldowns).
  [ERROR_CODES.RUNTIME_LIMIT]: { on: 'outside', end: 'cooldown' },
  // time: the retryAt its reason names.
  [ERROR_CODES.HOST_UNAVAILABLE]: { on: 'outside', end: 'time' },
  [ERROR_CODES.CI_NOT_STARTED]: { on: 'outside', end: 'time' },
  // docker: docker answers.
  [ERROR_CODES.DOCKER_UNAVAILABLE]: { on: 'outside', end: 'docker' },
  // disk: free disk is at least MIN_FREE_GB.
  [ERROR_CODES.DISK_LOW]: { on: 'outside', end: 'disk' },
  // connection: the starter's connection is ok.
  [ERROR_CODES.GIT_AUTH]: { on: 'outside', end: 'connection' },
  // An agent start that waits for a free place or for the server's pause, and a run that waits for its turn.
  [REASON.agentPlace]: { on: 'place', end: 'place' },
  [REASON.serverPause]: { on: 'place', end: 'place' },
  [REASON.queued]: { on: 'place', end: 'place' },
  [REASON.asksPlanner]: { on: 'planner', end: 'planner' },
  [REASON.sameInput]: { on: 'planner', end: 'input' },
  [REASON.waitsForMain]: { on: 'run', end: 'main' },
  // A backlog task that has not started: only the backlog scheduler wakes it, by starting the run. It holds no place.
  [REASON.notStarted]: { on: 'backlog', end: 'backlog' },
  // A run that waits for the runs of its parts, or for a part that is blocked.
  [ERROR_CODES.SUBTASKS_RUNNING]: { on: 'run', end: 'children' },
  [ERROR_CODES.SUBTASK_WAITING]: { on: 'run', end: 'children' },
  [ERROR_CODES.SUBTASK_BLOCKED]: { on: 'run', end: 'children' },
  // A run whose work is done and whose merge requests wait to be merged.
  [REASON.readyToMerge]: MERGE,
  [REASON.mergeWatchUnavailable]: MERGE,
  [REASON.mergeWatchStopped]: MERGE,
  // A run that cannot go on, held by the nearest planner: it acts on the run, or passes it on to a person.
  [ERROR_CODES.GIT_RULES]: HELD,
  [ERROR_CODES.REBASE_CONFLICT]: HELD,
  [ERROR_CODES.PARENT_TREE_CONFLICT]: HELD,
  [ERROR_CODES.BRANCH_IN_USE]: HELD,
  [ERROR_CODES.BRANCH_DIVERGED]: HELD,
  [ERROR_CODES.CI_NOT_RUN]: HELD,
  [ERROR_CODES.TEST_FLAKY]: HELD,
  [REASON.ciLogUnavailable]: HELD,
  [REASON.ciTimeout]: HELD,
  [REASON.stalled]: HELD,
  [REASON.loopLimit]: HELD,
  [REASON.didNotFit]: HELD,
  // A person: the run goes on when they act. A planner passes on a stop to a person with its reason.
  [ERROR_CODES.PIPELINE_UNFIXED]: PERSON,
  [REASON.returned]: PERSON,
  [NEEDS_ANSWERS]: PERSON,
  [REASON.passedOn]: PERSON,
  [ERROR_CODES.SPEND_LIMIT]: { on: 'person', end: 'spend' },
};

/** Every code a run can end failed with. A failed run whose code is not here, or that stores none, reads as `STEP_FAILED`. */
export const FAILED_ENDS: readonly string[] = [
  ERROR_CODES.STEP_FAILED,
  ERROR_CODES.CHECK_FAILED,
  ERROR_CODES.INPUT_MISSING,
  ERROR_CODES.IMAGE_MISSING,
  ERROR_CODES.WORKSPACE_LOST,
];

/** The failed end a stored code stands for: the code when it is listed, else `STEP_FAILED`. */
export function failedCode(code: unknown): string {
  return typeof code === 'string' && FAILED_ENDS.includes(code) ? code : ERROR_CODES.STEP_FAILED;
}

/** The tasks a run still waits for: the unmerged ones, and only while it waits on `WAITS_FOR_MAIN`. */
export function awaitedTasks<T extends { merged: boolean }>(code: unknown, dependsOn: readonly T[]): T[] {
  return code === REASON.waitsForMain ? dependsOn.filter((task) => !task.merged) : [];
}

/** The row of a code, or null when it has none. */
export function waitOf(code: unknown): Wait | null {
  return typeof code === 'string' && Object.hasOwn(WAITS, code) ? WAITS[code] : null;
}

/** Whether nothing but a person ends the wait of a code: its row is on a person and a person ends it. */
export function movesOnlyByPerson(code: unknown): boolean {
  const wait = waitOf(code);
  return wait?.on === 'person' && wait.end === 'person';
}

/** The one choice of a run or step that cannot go on for `code`: a wait when the table has a row for it, a failure otherwise. */
export function waitOrFail(code: string): { status: 'waiting'; wait: Wait } | { status: 'failed'; wait: null } {
  const wait = waitOf(code);
  return wait ? { status: 'waiting', wait } : { status: 'failed', wait: null };
}

interface OutsideWaitRead {
  code: string;
  message: string;
  retryAt: string | null;
}

function outsideEntryOf(code: unknown): Wait | null {
  const wait = waitOf(code);
  return wait?.on === 'outside' ? wait : null;
}

/**
 * The next try of an outside wait: the next boundary of a fixed grid of `everyMs` after `now`. It is fixed for the
 * whole try, so a pass inside it computes the same time and writes nothing new.
 */
export function nextTryAt(now: number, everyMs: number): string {
  return new Date(Math.floor(now / everyMs) * everyMs + everyMs).toISOString();
}

/** Reads a thrown error or a stored error record as an outside wait with its next try, or null when it is none. */
export function outsideWaitOf(error: unknown): OutsideWaitRead | null {
  if (typeof error !== 'object' || error === null) return null;
  const { code, message, retryAt, resumesAt } = error as Record<string, unknown>;
  if (outsideEntryOf(code) === null || typeof message !== 'string') return null;
  const next = typeof retryAt === 'string' ? retryAt : typeof resumesAt === 'string' ? resumesAt : null;
  return { code: code as string, message, retryAt: next };
}

/** The outside row of a waiting run's reason. */
export function outsideWaitOfRun(status: string, code: string | null | undefined): Wait | null {
  return status === 'waiting' ? outsideEntryOf(code) : null;
}

/** Whether a run is ready to merge: its work is done and it waits on the merge of its merge requests. */
export function waitsOnMerge(state: RunState, reason: StateReason | null | undefined): boolean {
  return state === 'waiting' && reason?.on === 'merge';
}

/**
 * Whether a run waits on a merge swarmloop watches: its work is done, its merge requests are stored and the watch has
 * not given up. A run with no merge request, or one the watch gave up on, waits on no watched merge.
 */
export function waitsOnWatchedMerge(state: RunState, reason: StateReason | null | undefined): boolean {
  return waitsOnMerge(state, reason) && !reason?.unwatched && reason?.code !== REASON.mergeWatchStopped;
}

/**
 * Whether a top-level run is active: it runs from its start until it is merged, closed or skipped. A merge wait counts
 * while swarmloop watches its merge request; a run with no merge request, or one the watch gave up on, is done. Planned
 * runs are not started, so they are not active.
 */
export function isActiveRun(state: RunState, reason: StateReason | null | undefined): boolean {
  if (isPlanned(state, reason) || state === 'done') return false;
  return waitsOnMerge(state, reason) ? waitsOnWatchedMerge(state, reason) : true;
}

/** Whether a run's work is done: it is done, or its work is done and it waits on the merge of its merge requests. */
export function workIsDone(state: RunState, reason: StateReason | null | undefined): boolean {
  return state === 'done' || waitsOnMerge(state, reason);
}

/** The waits on a person that no stop of the run caused: an answer to a question, a return, a run that went quiet. */
const OPEN_WAITS: readonly string[] = [NEEDS_ANSWERS, REASON.returned, REASON.stalled];

/** Whether a code is one a planner holds: its row is the held row. */
export function heldCode(code: unknown): boolean {
  return waitOf(code) === HELD;
}

/** Whether a planner holds the run: it failed, or it waits on a code the planner holds. Read by the code's row, not the stored `on`. */
export function heldByPlanner(state: RunState, reason: StateReason | null | undefined): boolean {
  return state === 'failed' || (state === 'waiting' && heldCode(reason?.code));
}

/** Whether a run waits on a person: a code whose row is a person row, read by the code's row, not the stored `on`. */
export function waitsForYou(state: RunState, reason: StateReason | null | undefined): boolean {
  return state === 'waiting' && waitOf(reason?.code)?.on === 'person';
}

/**
 * Whether a run waits for someone to act: the planner that holds it, a person, or the children of a part that is
 * blocked. An answer, a return and a stalled run are open waits, not stops, so they are not in it.
 */
export function blockedOnPerson(state: RunState, reason: StateReason | null | undefined): boolean {
  if (state !== 'waiting' || !reason || OPEN_WAITS.includes(reason.code)) return false;
  return heldByPlanner(state, reason) || waitsForYou(state, reason) || reason.code === ERROR_CODES.SUBTASK_BLOCKED;
}

/** Whether a run waits on a limit (rule 18): a move onto a new tree does not lift it, so the run keeps its wait. */
export function waitsOnLimit(state: RunState, reason: StateReason | null | undefined): boolean {
  return (
    state === 'waiting' &&
    (reason?.code === ERROR_CODES.SPEND_LIMIT || reason?.code === REASON.loopLimit || reason?.code === REASON.didNotFit)
  );
}

/**
 * The codes of a step's own wait for a place: the `WAITS` rows with `on` place except `queued`, which is a run
 * waiting for its turn and has no step going.
 */
export const STEP_PLACE_WAITS: readonly string[] = [REASON.agentPlace, REASON.serverPause];

/** Whether a step of the run is going: the run works, or its agent start waits for a free place or the server's pause. A run queued for its turn has no step going yet. */
export function stepRuns(state: RunState, reason: StateReason | null | undefined): boolean {
  return (
    state === 'working' || (state === 'waiting' && reason?.on === 'place' && STEP_PLACE_WAITS.includes(reason.code))
  );
}
