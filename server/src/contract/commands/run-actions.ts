import { ERROR_CODES, IMAGE_ERROR_CODES, SUBTASK_WAIT_CODES } from '../reasons/error-codes';
import type { ErrorCode } from '../reasons/error-codes';
import { NEEDS_ANSWERS, REASON } from '../reasons/reason-words';
import type { RunAction, RunOutcome, RunState } from '../states/run-state';

const RESUMABLE_BLOCKS: readonly string[] = [
  REASON.checkFailed,
  REASON.didNotFit,
  REASON.loopLimit,
  REASON.stopped,
  REASON.ciLogUnavailable,
  REASON.ciNotRun,
  REASON.ciTimeout,
  ERROR_CODES.SPEND_LIMIT,
  ERROR_CODES.PIPELINE_UNFIXED,
  ERROR_CODES.DISK_LOW,
  ERROR_CODES.TEST_FLAKY,
  ERROR_CODES.WORKSPACE_LOST,
  ERROR_CODES.BRANCH_IN_USE,
  ERROR_CODES.BRANCH_DIVERGED,
  ERROR_CODES.SUBTASK_BLOCKED,
  ERROR_CODES.PARENT_TREE_CONFLICT,
  ERROR_CODES.GIT_RULES,
  REASON.passedOn,
  ...IMAGE_ERROR_CODES,
];

/** The reason codes that need a person, each with the action that clears it. */
export const NEEDS_PERSON: Readonly<Record<string, RunAction>> = {
  [NEEDS_ANSWERS]: 'answer',
  [ERROR_CODES.GIT_AUTH]: 'resume',
  [ERROR_CODES.IMAGE_MISSING]: 'resume',
  [ERROR_CODES.WORKSPACE_LOST]: 'resume',
  [ERROR_CODES.BRANCH_IN_USE]: 'resume',
  [ERROR_CODES.BRANCH_DIVERGED]: 'resume',
  [ERROR_CODES.REBASE_CONFLICT]: 'rebase',
  [REASON.stopped]: 'resume',
  [REASON.stalled]: 'resume',
  [REASON.loopLimit]: 'resume',
  [ERROR_CODES.SPEND_LIMIT]: 'resume',
  [REASON.checkFailed]: 'resume',
  [REASON.didNotFit]: 'resume',
  [REASON.ciNotRun]: 'resume',
  [REASON.ciLogUnavailable]: 'resume',
  [REASON.ciTimeout]: 'resume',
  [ERROR_CODES.PIPELINE_UNFIXED]: 'resume',
  [ERROR_CODES.SUBTASK_BLOCKED]: 'resume',
  [ERROR_CODES.PARENT_TREE_CONFLICT]: 'resume',
  [ERROR_CODES.DISK_LOW]: 'resume',
  [ERROR_CODES.TEST_FLAKY]: 'resume',
  [ERROR_CODES.GIT_RULES]: 'resume',
  [REASON.passedOn]: 'resume',
  [ERROR_CODES.INPUT_MISSING]: 'replay',
  [ERROR_CODES.RESOURCE_UNKNOWN]: 'replay',
  [ERROR_CODES.STEP_FAILED]: 'resume',
};

/** The waiting reason codes that end by themselves: the run tries again without a person. */
export const AUTO_RETRY_CODES: readonly string[] = [
  ERROR_CODES.RUNTIME_LIMIT,
  ERROR_CODES.HOST_UNAVAILABLE,
  ERROR_CODES.CI_NOT_STARTED,
  ERROR_CODES.DOCKER_UNAVAILABLE,
  ERROR_CODES.SUBTASKS_RUNNING,
  ERROR_CODES.SUBTASK_WAITING,
  REASON.agentPlace,
  REASON.serverPause,
  REASON.asksPlanner,
  REASON.sameInput,
  REASON.waitsForMain,
];

/** The waiting codes whose next try is timed: a person may try now. */
export const TIMED_RETRY_CODES: readonly string[] = [
  ERROR_CODES.HOST_UNAVAILABLE,
  ERROR_CODES.CI_NOT_STARTED,
  ERROR_CODES.DOCKER_UNAVAILABLE,
  ERROR_CODES.RUNTIME_LIMIT,
];

/** The codes of a run whose work is done and whose merge requests wait. */
const MERGE_WAITS: readonly string[] = [REASON.readyToMerge, REASON.mergeWatchUnavailable, REASON.mergeWatchStopped];

/** What a run holds besides its state and code that changes which actions it offers. */
interface ActionFacts {
  /** The run holds a rebase conflict parked for implement, so Resume has it resolved. */
  parkedConflict?: boolean;
  /** How a done run ended. */
  outcome?: RunOutcome | null;
}

/** The actions of a run that waits on a person: an answer, or a resume where the code can be resumed, and always a Rebase. */
function personActions(reasonCode: string, facts: ActionFacts): RunAction[] {
  if (reasonCode === NEEDS_ANSWERS) return ['answer', 'replay', 'rebase'];
  if (reasonCode === ERROR_CODES.REBASE_CONFLICT && facts.parkedConflict) return ['resume', 'replay', 'rebase'];
  return RESUMABLE_BLOCKS.includes(reasonCode) ? ['resume', 'replay', 'rebase'] : ['replay', 'rebase'];
}

/** The actions of a waiting run: a wait the server ends by itself keeps Stop, the others ask for a person. */
function waitingActions(reasonCode: string | null, facts: ActionFacts): RunAction[] {
  if (reasonCode === null) return ['resume', 'replay', 'rebase'];
  if (reasonCode === REASON.queued || reasonCode === REASON.notStarted) return [];
  if (reasonCode === REASON.agentPlace || reasonCode === REASON.serverPause) return ['stop', 'replay'];
  if (MERGE_WAITS.includes(reasonCode)) return ['replay', 'rebase'];
  if (
    reasonCode === ERROR_CODES.RUNTIME_LIMIT ||
    reasonCode === ERROR_CODES.GIT_AUTH ||
    reasonCode === REASON.stalled ||
    reasonCode === REASON.returned
  ) {
    return ['resume', 'replay', 'rebase'];
  }
  if (
    TIMED_RETRY_CODES.includes(reasonCode) ||
    reasonCode === REASON.asksPlanner ||
    reasonCode === REASON.sameInput ||
    reasonCode === REASON.waitsForMain ||
    SUBTASK_WAIT_CODES.includes(reasonCode as ErrorCode)
  ) {
    return ['stop', 'resume', 'replay', 'rebase'];
  }
  return personActions(reasonCode, facts);
}

function workingActions(reasonCode: string | null): RunAction[] {
  if (reasonCode === REASON.stopping) return ['stop'];
  return reasonCode === REASON.recovering ? [] : ['stop', 'replay'];
}

function doneActions(outcome: RunOutcome | null | undefined): RunAction[] {
  return outcome === 'closed' ? ['replay'] : [];
}

/** The one place that says which actions a state allows. */
export function actionsFor(state: RunState, reasonCode: string | null = null, facts: ActionFacts = {}): RunAction[] {
  switch (state) {
    case 'working':
      return workingActions(reasonCode);
    case 'waiting':
      return waitingActions(reasonCode, facts);
    case 'stopped':
    case 'failed':
      return ['resume', 'replay', 'rebase'];
    case 'done':
      return doneActions(facts.outcome);
  }
}
