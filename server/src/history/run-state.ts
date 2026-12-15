import { SERVER_INSTANCE } from '../core/runtime/server-instance';
import { NEEDS_ANSWERS, REASON } from '../contract/states/run-state';
import type { MergeOutcome, RunOutcome, RunState, StateReason } from '../contract/states/run-state';
import type { TaskRunState } from '../contract/steps/subtask';
import { stoppedWords } from '../contract/states/state-words';
import { waitOf } from '../contract/states/waits';
import type { StoredAgents } from '../contract/api';
import { waitRecord } from './waits/wait-since';
import type { RunEntity } from './entities';

/** What the run row alone cannot say. */
export interface StateFacts {
  /** A Stop is accepted and has not finished. */
  stopping?: boolean;
  /** The owner is gone and its container still runs: the run waits for it. */
  recovering?: boolean;
  /** A command is accepted or executing and the run is not claimed yet. */
  queued?: boolean;
  /** An open question or a link still waits for a person. */
  needsAnswers?: boolean;
  /** An open question waits for the planner of the backlog, not yet for a person. */
  asksPlanner?: boolean;
  /** What the agent starts of a running run wait for before their first output: a free place or the server's pause. */
  startWait?: StateReason;
}

/** The view of a run: its state, the one record of why, and how a done run ended. */
export interface DerivedState {
  state: RunState;
  reason: StateReason | null;
  outcome: RunOutcome | null;
}

type StateRow = Pick<RunEntity, 'status'> &
  Partial<Pick<RunEntity, 'currentStep' | 'attemptsReview' | 'attemptsPipeline' | 'attemptsChecks'>> & {
    stateReason?: string | null;
    mergeOutcome?: string | null;
  };

/** Statuses whose writers store the whole state: the facts of the documents do not change it. */
export const WRITTEN_WHOLE = ['running', 'done', 'failed', 'stopped'];

/** The reasons the facts of the open items and the row give: any other stored reason is its writer's own. */
const FACT_REASONS: string[] = [NEEDS_ANSWERS, REASON.asksPlanner, REASON.returned];

/** The stored waits that the facts of the row and its open items give again, so a stale record is not kept. */
const FROM_FACTS: string[] = [NEEDS_ANSWERS, REASON.returned];

/** The record of a wait, a stop or a failure as its row stores it. A wait of the table reads what it waits on. */
function readReason(stored: string | null | undefined): StateReason | null {
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as Partial<StateReason>;
    if (typeof parsed.code !== 'string') return null;
    const on = parsed.on ?? waitOf(parsed.code)?.on;
    return {
      code: parsed.code,
      message: String(parsed.message ?? ''),
      ...(on ? { on } : {}),
      ...(typeof parsed.since === 'string' ? { since: parsed.since } : {}),
      ...(typeof parsed.task === 'string' ? { task: parsed.task } : {}),
      ...(typeof parsed.by === 'string' ? { by: parsed.by } : {}),
      ...(parsed.limit ? { limit: parsed.limit } : {}),
      ...(typeof parsed.retryAt === 'string' ? { retryAt: parsed.retryAt } : {}),
      ...(parsed.refusedStart === true ? { refusedStart: true as const } : {}),
    };
  } catch {
    return null;
  }
}

/** The outcome of a done run's merge requests, null while they wait or when the stored text is not one. */
export function readOutcome(stored: string | null | undefined): MergeOutcome | null {
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as Partial<MergeOutcome>;
    return 'merged' in parsed || 'closed' in parsed ? (parsed as MergeOutcome) : null;
  } catch {
    return null;
  }
}

/** How a done run ended: its merge outcome, or a skip by its reason. Null for any run that did not end. */
function outcomeOf(run: StateRow, reason: StateReason | null): RunOutcome | null {
  if (reason?.code === REASON.skipped) return 'skipped';
  const merge = readOutcome(run.mergeOutcome);
  return merge ? ('merged' in merge ? 'merged' : 'closed') : null;
}

function reasonOf(code: string, message: string): StateReason {
  const on = waitOf(code)?.on;
  return { code, message, ...(on ? { on } : {}) };
}

type Derived = { state: RunState; reason: StateReason | null };

/** A stopped run's reason says who stopped it and what starts it again. */
function stoppedState(stored: StateReason | null): Derived {
  return {
    state: 'stopped',
    reason: { ...(stored ?? reasonOf(REASON.stopped, '')), code: REASON.stopped, message: stoppedWords(stored?.by) },
  };
}

/** A run that waits on the done work of its merge requests, with the record its writer stored or the default one. */
function mergeWait(stored: StateReason | null): Derived {
  return {
    state: 'waiting',
    reason: { ...(stored ?? reasonOf(REASON.readyToMerge, 'Ready to merge')), on: 'merge' },
  };
}

/** The facts of the open items and the row decide the state of a run that waits and has no wait of its own stored. */
function unfinishedState(run: StateRow, stored: StateReason | null, facts: StateFacts): Derived {
  if (facts.queued) return { state: 'waiting', reason: reasonOf(REASON.queued, 'queued for its turn') };
  if (stored && keepsOwnWait(stored.code)) return { state: 'waiting', reason: stored };
  if (facts.needsAnswers) return { state: 'waiting', reason: reasonOf(NEEDS_ANSWERS, 'waiting for a person') };
  if (facts.asksPlanner) {
    return { state: 'waiting', reason: reasonOf(REASON.asksPlanner, 'waiting for the backlog planner') };
  }
  if (isReturned(run)) return { state: 'waiting', reason: reasonOf(REASON.returned, 'returned to implement') };
  return { state: 'waiting', reason: null };
}

/** A run stored `waiting` keeps the wait it was written with, a wait on a person included, unless the facts give that wait again. */
function keepsOwnWait(code: string): boolean {
  return !FROM_FACTS.includes(code) && waitOf(code) !== null;
}

function workingState(stored: StateReason | null, facts: StateFacts): Derived {
  if (facts.recovering) return { state: 'working', reason: stored };
  if (facts.stopping) return { state: 'working', reason: reasonOf(REASON.stopping, 'a stop is in flight') };
  if (!facts.startWait && stored && waitOf(stored.code)?.on === 'place') return { state: 'waiting', reason: stored };
  return facts.startWait
    ? { state: 'waiting', reason: { on: 'place', ...facts.startWait } }
    : { state: 'working', reason: null };
}

/** Today's facts to the five states. The only place that maps `status` and the facts to a state. */
function deriveState(run: StateRow, facts: StateFacts = {}): DerivedState {
  const stored = readReason(run.stateReason);
  const outcome = outcomeOf(run, stored);
  if (outcome === 'skipped') return { state: 'done', reason: stored, outcome };
  const { state, reason } = ((): Derived => {
    switch (run.status) {
      case 'running':
        return workingState(stored, facts);
      case 'done':
        return outcome ? { state: 'done', reason: stored } : mergeWait(stored);
      case 'stopped':
        return stoppedState(stored);
      case 'failed':
        return stored?.code === REASON.stopped ? stoppedState(stored) : { state: 'failed', reason: stored };
      default:
        return unfinishedState(run, stored, facts);
    }
  })();
  return { state, reason, outcome: state === 'done' ? outcome : null };
}

type StoredRow = StateRow & Partial<Pick<RunEntity, 'state'>>;

/** The view of the run as its row stores it. A row with no state waits on a person with no reason. */
export function storedState(run: StoredRow): DerivedState {
  if (!run.state) return { state: 'waiting', reason: null, outcome: null };
  const reason = readReason(run.stateReason);
  const state = run.state as RunState;
  return { state, reason, outcome: state === 'done' ? outcomeOf(run, reason) : null };
}

/** What a run view knows beyond the row: a request in flight. */
export interface LiveFacts {
  queued?: boolean;
  stopping?: boolean;
}

/**
 * The stored state with the live facts a request or the process adds. Without any, it is the stored state, except that
 * a run which waits for the container of a dead owner shows as working, as the run page and the list always showed it.
 */
export function liveState(run: StoredRow, live: LiveFacts): DerivedState {
  const held = storedState(run);
  const stored = held.reason?.code === REASON.recovering ? { ...held, reason: null } : held;
  if (live.queued && stored.state === 'waiting' && stored.reason?.on !== 'merge') {
    return { state: 'waiting', reason: reasonOf(REASON.queued, 'queued for its turn'), outcome: null };
  }
  if (stored.state !== 'working' || !live.stopping) return stored;
  return { state: 'working', reason: reasonOf(REASON.stopping, 'a stop is in flight'), outcome: null };
}

/** The columns that hold a run's stored state, for a read that takes them. */
export const STATE_READ_COLUMNS = ['state', 'stateReason'] as const;

/** The state columns a run's agent start wait is stored in. */
export type StartWaitColumns = Pick<RunEntity, 'state' | 'stateReason'>;

/** The state columns of a running run whose agent start waits for `wait`, or waits for nothing. Persist with `recordStartWait`. */
export function startWaitColumns(wait: StateReason | null): StartWaitColumns {
  const derived = deriveState({ status: 'running' }, wait ? { startWait: wait } : {});
  return { state: derived.state, stateReason: derived.reason ? JSON.stringify(derived.reason) : null };
}

/** The state columns of `columns` that the row `seen` does not show yet: nothing when it shows them all. */
export function unseenStartWait(seen: StartWaitColumns, columns: StartWaitColumns): Partial<StartWaitColumns> {
  return {
    ...(seen.state === columns.state ? {} : { state: columns.state }),
    ...(seen.stateReason === columns.stateReason ? {} : { stateReason: columns.stateReason }),
  };
}

/** The state a row's status, reason and merge outcome give with no facts. */
export function stateOfStatus(
  row: Pick<RunEntity, 'status'> & { stateReason?: string | null; mergeOutcome?: string | null },
): Pick<RunEntity, 'state' | 'stateReason'> {
  const derived = deriveState(row);
  return { state: derived.state, stateReason: derived.reason ? JSON.stringify(derived.reason) : null };
}

/**
 * Whether the writer of the row stored its whole state: a running, done or failed row with a state, or a reason of
 * its own. The facts of its open items cannot change it.
 */
export function keepsWrittenState(run: Pick<RunEntity, 'status' | 'state' | 'stateReason'>): boolean {
  if (run.state !== null && WRITTEN_WHOLE.includes(run.status)) return true;
  const code = readReason(run.stateReason)?.code;
  return code !== undefined && !FACT_REASONS.includes(code);
}

/** The columns `writeOpenItemState` writes. */
export const OPEN_ITEM_COLUMNS: readonly (keyof RunEntity)[] = ['state', 'stateReason'];

/**
 * Sets the state of a run from the facts of its open items, in memory. A row that `keepsWrittenState` stays as its
 * writer stored it. Persist it with `RunOpenItems.hold`.
 */
export function writeOpenItemState(
  run: StateRow & Pick<RunEntity, 'state' | 'stateReason'>,
  facts: Pick<StateFacts, 'needsAnswers' | 'asksPlanner'>,
): void {
  if (keepsWrittenState(run)) return;
  const derived = deriveState(run, facts);
  run.state = derived.state;
  run.stateReason = derived.reason ? JSON.stringify(derived.reason) : null;
}

export interface RunStateChange {
  status: string;
  currentStep?: string;
  ownerPid?: number | null;
  ownerInstance?: string | null;
  activeAttempt?: string | null;
  reason?: StateReason | null;
  facts?: StateFacts;
  /** How the merge requests of a done run ended. Kept while the run stays done, cleared when it leaves `done`. */
  merge?: MergeOutcome;
  /** When the merge watch first saw the run done. Kept like `merge`. */
  doneAt?: string;
  /** When the change is made: the time a wait begins at, when its code is new. */
  at?: string;
}

type StateColumns = Pick<
  RunEntity,
  | 'status'
  | 'currentStep'
  | 'ownerPid'
  | 'ownerInstance'
  | 'activeAttempt'
  | 'state'
  | 'stateReason'
  | 'mergeOutcome'
  | 'doneAt'
  | 'endedAt'
>;

/** The columns a state change writes. `finalFigures` is null for a run that is not done; a done write leaves it out, so the run keeps its figures. */
type StateWrite = StateColumns & { finalFigures?: null };

/** When the run ended: kept once set while the status stays done or failed, else the done time or the change's time; null for any other status. */
function endedAtOf(current: string | null | undefined, change: RunStateChange): string | null {
  if (change.status !== 'done' && change.status !== 'failed') return null;
  return current ?? change.doneAt ?? change.at ?? null;
}

/** The columns of a run row that `change` sets. Used for an insert and for a conditional update. */
export function stateColumns(
  current: Pick<StateColumns, 'currentStep' | 'ownerInstance' | 'activeAttempt'> &
    Partial<Pick<StateColumns, 'mergeOutcome' | 'doneAt' | 'endedAt' | 'stateReason'>> &
    Partial<Pick<RunEntity, 'attemptsReview' | 'attemptsPipeline' | 'attemptsChecks'>>,
  change: RunStateChange,
): StateWrite {
  const status = change.status;
  const done = status === 'done';
  const mergeOutcome = done ? (change.merge ? JSON.stringify(change.merge) : (current.mergeOutcome ?? null)) : null;
  const derived = deriveState(
    {
      status,
      currentStep: change.currentStep ?? current.currentStep,
      attemptsReview: current.attemptsReview,
      attemptsPipeline: current.attemptsPipeline,
      attemptsChecks: current.attemptsChecks,
      stateReason: change.reason ? JSON.stringify(change.reason) : null,
      mergeOutcome,
    },
    change.facts,
  );
  const written = derived.reason ?? change.reason ?? null;
  const reason =
    written && derived.state === 'waiting' ? waitRecord(readReason(current.stateReason), written, change.at) : written;
  return {
    status,
    currentStep: change.currentStep ?? current.currentStep,
    ownerPid: change.ownerPid ?? null,
    ownerInstance: change.ownerInstance === undefined ? current.ownerInstance : change.ownerInstance,
    activeAttempt: change.activeAttempt === undefined ? current.activeAttempt : change.activeAttempt,
    state: derived.state,
    stateReason: reason ? JSON.stringify(reason) : null,
    mergeOutcome,
    doneAt: done ? (change.doneAt ?? current.doneAt ?? null) : null,
    endedAt: endedAtOf(current.endedAt, change),
    ...(done ? {} : { finalFigures: null }),
  };
}

/** Whether the run was sent back to implement by a failed review, checks or pipeline and now waits there. */
export function isReturned(run: StateRow): boolean {
  return (
    run.status === 'waiting' &&
    run.currentStep === 'implement' &&
    ((run.attemptsReview ?? 0) > 0 || (run.attemptsPipeline ?? 0) > 0 || (run.attemptsChecks ?? 0) > 0)
  );
}

/** Gives the wait record of a waiting run that has no `since` the time `at`: the writer that stored it had no clock. */
export function stampWaitSince(run: Pick<RunEntity, 'state' | 'stateReason'>, at: string): void {
  const record = run.state === 'waiting' ? readReason(run.stateReason) : null;
  if (record && !record.since) run.stateReason = JSON.stringify(waitRecord(null, record, at));
}

/** Gives a run that is done or failed and has no ended time the time `at`: the writer that ended it had no clock. */
export function stampEndedAt(run: Pick<RunEntity, 'status' | 'endedAt'>, at: string): void {
  if (!run.endedAt) run.endedAt = endedAtOf(null, { status: run.status, at });
}

/** Moves a run to a state in memory. Persist it with `change`, `claim` or `finalize`. */
export function writeRunState(
  run: Omit<StateColumns, 'mergeOutcome' | 'doneAt' | 'endedAt'> &
    Partial<Pick<StateColumns, 'mergeOutcome' | 'doneAt' | 'endedAt'>>,
  change: RunStateChange,
): void {
  Object.assign(run, stateColumns(run, change));
}

/** Marks the run as an epic from `at`, in memory. Persist it with `change`. */
export function markEpic(run: Pick<RunEntity, 'epicAt'>, at: string): void {
  run.epicAt = at;
}

/** Clears the epic mark, in memory. Persist it with `change`. */
export function clearEpic(run: Pick<RunEntity, 'epicAt'>): void {
  run.epicAt = null;
}

/** The column that holds the run's title. Persist it with `RunRepository.recordTitle`. */
export function titleColumns(title: string): Pick<RunEntity, 'title'> {
  return { title };
}

/** The columns of a run that a step takes. */
export function claimedColumns(step: string, activeAttempt: string): StateWrite {
  return stateColumns(
    { currentStep: step, ownerInstance: SERVER_INSTANCE, activeAttempt },
    { status: 'running', currentStep: step, ownerPid: process.pid, ownerInstance: SERVER_INSTANCE, activeAttempt },
  );
}

/** The columns that free a run when a visit is stored. Status and step are the caller's. */
export function releasedColumns(): Pick<StateColumns, 'ownerPid' | 'activeAttempt'> {
  return { ownerPid: null, activeAttempt: null };
}

/** When the run started to wait for the container of a dead owner. Null when it does not wait. */
export function recoveringSince(run: RunEntity): number | null {
  const reason = run.state === 'working' && run.stateReason ? readReason(run.stateReason) : null;
  if (reason?.code !== REASON.recovering) return null;
  const since = Date.parse(reason.message);
  return Number.isFinite(since) ? since : null;
}

/** The columns a person takes over a run from `machine` with: the person, their agent lists and when. */
export function ownerColumns(
  login: string,
  agents: StoredAgents | null,
  at: string,
): Pick<RunEntity, 'startedBy' | 'agents' | 'ownerSince'> {
  return { startedBy: login, agents, ownerSince: at };
}

/** The select column `planned` of a raw read over the run table `alias`: 1 for a planned run, else 0. */
export function plannedColumn(alias: string): string {
  return `IFNULL(${alias}.state = 'waiting' AND ${alias}.state_reason LIKE '%"code":"${REASON.notStarted}"%', 0) AS planned`;
}

/** The columns of a run row that tell the status of the task the run holds. */
export type TaskStateRow = Pick<
  RunEntity,
  'status' | 'taskStatus' | 'state' | 'stateReason' | 'mergeOutcome' | 'currentStep'
>;

/** The select expression of a raw read over the run table `alias`: the run's `TaskStateRow` as one JSON object. */
export function taskStateColumn(alias: string): string {
  return `json_object('status', ${alias}.status, 'taskStatus', ${alias}.task_status, 'state', ${alias}.state,
    'stateReason', ${alias}.state_reason, 'mergeOutcome', ${alias}.merge_outcome, 'currentStep', ${alias}.current_step)`;
}

/** The SQL condition of a raw read over the run table `alias` that holds for a run done with a merged outcome (`readOutcome` reads the same). */
export function mergedRunSql(alias: string): string {
  return `(${alias}.state = 'done' AND CASE WHEN json_valid(${alias}.merge_outcome)
    THEN json_extract(${alias}.merge_outcome, '$.merged') IS NOT NULL ELSE 0 END)`;
}

/** The SQL condition of a raw read over the run table `alias` that holds for a run done with no merge outcome: a skipped run. */
export function skippedRunSql(alias: string): string {
  return `(${alias}.state = 'done' AND COALESCE(${alias}.merge_outcome, '') = '')`;
}

/** A run's own state as far as the status of its task needs it. */
export function taskRunStateOf(run: StoredRow): TaskRunState & Pick<DerivedState, 'outcome'> {
  const { state, reason, outcome } = storedState(run);
  return { state, stateReason: reason, outcome, currentStep: run.currentStep ?? '' };
}

/** The state columns of a waiting run that carries `reason`, written at `at`, for an update of the row. */
export function waitColumns(run: RunEntity, reason: StateReason, at: string): Pick<RunEntity, 'state' | 'stateReason'> {
  const next = { ...run };
  writeRunState(next, { status: 'waiting', reason, at });
  return { state: next.state, stateReason: next.stateReason };
}
