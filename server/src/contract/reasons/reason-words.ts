import { ERROR_CODES } from './error-codes';

/** Which runtime's usage limit a waiting run waits for, and when it goes on by itself. Times are UTC, ISO 8601. */
export interface LimitState {
  runtime: string;
  window?: string;
  resetsAt?: string;
  resumesAt: string;
}

/** What a waiting run waits on: the run of a part, a planner (the backlog planner, or the planner that holds a stop), a person, a merge, something outside swarmloop, a free place, or its turn in the backlog. */
export type WaitOn = 'run' | 'planner' | 'person' | 'merge' | 'outside' | 'place' | 'backlog';

/** The one record of a wait, of a stop and of a failure: why a run is in its state. */
export interface StateReason {
  code: string;
  /** Plain words: what the run waits on and, for a person, what the person does. */
  message: string;
  /** What a waiting run waits on: a planner when it holds a stop, a person when a planner passed it on. */
  on?: WaitOn;
  /** When the wait began, UTC, ISO 8601. It is kept while the code stays the same. */
  since?: string;
  /** The id of the task a wait on a task waits for. */
  task?: string;
  /** Who stopped the run, on a stopped reason: the login of a person, or the planner that stopped it. */
  by?: string;
  /** Set with `RUNTIME_LIMIT`. */
  limit?: LimitState;
  /**
   * The next automatic try, UTC, ISO 8601: set with `HOST_UNAVAILABLE`, `CI_NOT_STARTED` and `DOCKER_UNAVAILABLE`.
   * The environment wait of `WAITS_FOR_MAIN` has none while a try of main's environment runs, and its words say the file
   * is being tried again on main; after a failed try it carries the next try.
   */
  retryAt?: string;
  /** Set with `HOST_UNAVAILABLE` when the chain's ask after a same-input refusal met a model host outage. */
  refusedStart?: true;
  /** Set on a merge wait of a run that has no merge request, so nothing watches it: the run is Done, not active. */
  unwatched?: true;
}

/** The codes of a state reason. */
export const REASON = {
  returned: 'RETURNED',
  stopped: 'STOPPED',
  checkFailed: 'CHECK_FAILED',
  didNotFit: 'DID_NOT_FIT',
  loopLimit: 'LOOP_LIMIT',
  ciLogUnavailable: 'CI_LOG_UNAVAILABLE',
  ciNotRun: ERROR_CODES.CI_NOT_RUN,
  ciTimeout: 'CI_TIMEOUT',
  noCi: 'NO_CI',
  queued: 'QUEUED',
  stopping: 'STOPPING',
  readyToMerge: 'READY_TO_MERGE',
  mergeWatchUnavailable: 'MERGE_WATCH_UNAVAILABLE',
  mergeWatchStopped: 'MERGE_WATCH_STOPPED',
  skipped: 'SKIPPED',
  stalled: 'STALLED',
  agentPlace: 'AGENT_PLACE',
  serverPause: 'SERVER_PAUSE',
  asksPlanner: 'ASKS_PLANNER',
  sameInput: 'SAME_INPUT',
  waitsForMain: 'WAITS_FOR_MAIN',
  notStarted: 'NOT_STARTED',
  passedOn: 'PASSED_ON',
  /** A command of the run waits for its running step to end. Derived from the interrupt, never stored. */
  leaving: 'LEAVING_STEP',
} as const;

/** The reason code of a run that waits for answers. */
export const NEEDS_ANSWERS = 'NEEDS_ANSWERS';

/** The sentence of a command that waits for its running step: the command, the step, and the next try of a Docker that did not answer. */
export function leavingWords(wait: { command: string; step: string; retryAt?: string }): string {
  const command = `${wait.command.charAt(0).toUpperCase()}${wait.command.slice(1)}`;
  const docker = wait.retryAt ? ` Docker did not answer; it is tried again at ${wait.retryAt}.` : '';
  return `${command} waits for the running ${wait.step} step to end.${docker}`;
}

/** Who acts next: the server (`working`), a person (`person`), nobody (`done`, `neutral`), or a fault (`error`). */
export type StateTone = 'working' | 'person' | 'error' | 'done' | 'neutral';

export type StateIcon =
  | 'working'
  | 'person'
  | 'paused'
  | 'retrying'
  | 'subtasks'
  | 'queued'
  | 'pending'
  | 'not-started'
  | 'failed'
  | 'stopped'
  | 'ready'
  | 'merged'
  | 'closed'
  | 'skipped';
