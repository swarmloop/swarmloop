import { ERROR_CODES } from '../reasons/error-codes';
import { NEEDS_ANSWERS, REASON } from '../reasons/reason-words';
import { failedCode, waitOf } from './waits';

const PLANNER = 'Waits for its planner';
const PERSON = 'Waits for you';
const HOST = 'Waits for the code host';

/** What a waiting run waits for, by the code of its reason: the title of the card that says so. Every code of `WAITS` has one. */
export const WAIT_TITLES: Readonly<Record<string, string>> = {
  [ERROR_CODES.RUNTIME_LIMIT]: 'Waits for its agent',
  [ERROR_CODES.HOST_UNAVAILABLE]: HOST,
  [ERROR_CODES.CI_NOT_STARTED]: HOST,
  [ERROR_CODES.DOCKER_UNAVAILABLE]: 'Waits for Docker',
  [ERROR_CODES.DISK_LOW]: 'Waits for disk space',
  [ERROR_CODES.GIT_AUTH]: HOST,
  [REASON.agentPlace]: 'Waits for a free place',
  [REASON.serverPause]: 'Waits for the server',
  [REASON.queued]: 'Waits for its turn',
  [REASON.asksPlanner]: PLANNER,
  [REASON.sameInput]: PLANNER,
  [REASON.waitsForMain]: 'Waits for the main run',
  [REASON.notStarted]: 'Waits to start',
  [ERROR_CODES.SUBTASKS_RUNNING]: 'Waits for its parts',
  [ERROR_CODES.SUBTASK_WAITING]: 'Waits for another task',
  [ERROR_CODES.SUBTASK_BLOCKED]: PLANNER,
  [REASON.readyToMerge]: 'Waits to merge',
  [REASON.mergeWatchUnavailable]: HOST,
  [REASON.mergeWatchStopped]: PERSON,
  [ERROR_CODES.GIT_RULES]: PLANNER,
  [ERROR_CODES.REBASE_CONFLICT]: PLANNER,
  [ERROR_CODES.PARENT_TREE_CONFLICT]: PLANNER,
  [ERROR_CODES.BRANCH_IN_USE]: PLANNER,
  [ERROR_CODES.BRANCH_DIVERGED]: PLANNER,
  [ERROR_CODES.CI_NOT_RUN]: PLANNER,
  [ERROR_CODES.TEST_FLAKY]: PLANNER,
  [REASON.ciLogUnavailable]: PLANNER,
  [REASON.ciTimeout]: PLANNER,
  [REASON.stalled]: PLANNER,
  [REASON.loopLimit]: PLANNER,
  [REASON.didNotFit]: PLANNER,
  [ERROR_CODES.PIPELINE_UNFIXED]: PERSON,
  [REASON.returned]: PERSON,
  [NEEDS_ANSWERS]: 'Waits for your answer',
  [REASON.passedOn]: 'Passed on to you',
  [ERROR_CODES.SPEND_LIMIT]: PERSON,
  // The ends that fail a run: the same table, so every code a run can end with has its title.
  [ERROR_CODES.STEP_FAILED]: 'The step failed',
  [ERROR_CODES.CHECK_FAILED]: 'A check failed again',
  [ERROR_CODES.INPUT_MISSING]: 'An input is missing',
  [ERROR_CODES.IMAGE_MISSING]: 'The image is missing',
  [ERROR_CODES.WORKSPACE_LOST]: 'The workspace was lost',
};

/** The title of a run that waits for tasks, whatever its code says. */
const TASK_WAIT = 'Waits for a task';

/** The title of the card of a wait, or null for a code with no row in `WAITS`. A run that waits for tasks says so. */
export function waitTitle(code: unknown, awaitsTasks = false): string | null {
  if (awaitsTasks) return TASK_WAIT;
  return waitOf(code) && typeof code === 'string' ? (WAIT_TITLES[code] ?? null) : null;
}

/** The title of the card of a failed run, by the code of its end. */
export function failedTitle(code: unknown): string {
  return WAIT_TITLES[failedCode(code)];
}
