import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { NEEDS_ANSWERS, REASON, type StateReason } from '../../../contract/reasons/reason-words';
import { failedCode, WAITS } from '../../../contract/states/waits';
import { CHECK_BLOCK_SENTENCE } from '../../../steps/shared/visits/check-block-resume';

/** The words of a wait; `tasks` names the tasks a run still waits for, when it waits for any. */
type WaitSentence = (reason: StateReason, tasks?: readonly string[]) => string;

/** A wait whose stored message is its sentence: a held code, whose message names its holder. */
const stored: WaitSentence = (reason) => reason.message;

const says =
  (text: string): WaitSentence =>
  () =>
    text;

/** A part that waits for a sibling: the stored message names the sibling, and the part goes on when it has merged. */
const waitsForSibling: WaitSentence = ({ message }) =>
  `${message.charAt(0).toUpperCase()}${message.slice(1)}. It goes on by itself once that task merges.`;

/** A run that waits for main, or for the tasks it depends on: it goes on by itself once they merge. */
function waitsForTasks(tasks: readonly string[]): string {
  if (tasks.length === 0) return 'It waits for the main run to finish and goes on by itself.';
  const one = tasks.length === 1;
  return `It waits for ${one ? 'the task' : 'the tasks'} ${tasks.join(', ')} to merge. It goes on by itself once ${one ? 'it has' : 'they have'} merged, rebased onto the new main, and needs nothing from you.`;
}

/** What every failed end says of who acts: the planner holds the run. */
const PLANNER_HOLDS = 'Its planner has the run, so you need do nothing unless it passes the run on to you.';

/**
 * The one sentence of a wait, by its code: what the run waits for, by the name of the task, the planner, the host or
 * the person, and whether it goes on by itself or needs the person. Every code of `WAITS` has an entry.
 */
export const WAIT_SENTENCES: Readonly<Record<string, WaitSentence>> = {
  [ERROR_CODES.RUNTIME_LIMIT]: says('It waits for its agent to be free after the usage limit and goes on by itself.'),
  [ERROR_CODES.HOST_UNAVAILABLE]: says('It waits for the code host to answer and tries again by itself.'),
  [ERROR_CODES.CI_NOT_STARTED]: says('It waits for the code host to start CI and tries again by itself.'),
  [ERROR_CODES.DOCKER_UNAVAILABLE]: says('It waits for Docker to answer and tries again by itself.'),
  [ERROR_CODES.DISK_LOW]: says('It waits for free disk space and goes on by itself when there is enough.'),
  [ERROR_CODES.GIT_AUTH]: says('It waits for the code host to accept its sign-in and goes on by itself when it does.'),
  [REASON.agentPlace]: says('It waits for a free place to run its agent and starts by itself when one is free.'),
  [REASON.serverPause]: says('It waits for the server to be resumed and goes on by itself then.'),
  [REASON.queued]: says('It waits for its turn and starts by itself.'),
  [REASON.asksPlanner]: says('It waits for its planner to answer its question and goes on by itself.'),
  [REASON.sameInput]: says('It waits for its planner to change what it was given, so the same input is not run again.'),
  [REASON.waitsForMain]: (_reason, tasks = []) => waitsForTasks(tasks),
  [REASON.notStarted]: says('It waits for the backlog to start it.'),
  [ERROR_CODES.SUBTASKS_RUNNING]: says('It waits for its parts to finish and goes on by itself.'),
  [ERROR_CODES.SUBTASK_WAITING]: waitsForSibling,
  [ERROR_CODES.SUBTASK_BLOCKED]: says('A part of this run is blocked and its planner holds the part.'),
  [REASON.readyToMerge]: says('It waits for its merge request to be merged and goes on by itself.'),
  [REASON.mergeWatchUnavailable]: says(
    'It waits for the code host to report its merge request and looks again by itself.',
  ),
  [REASON.mergeWatchStopped]: says('It waits for you: nothing watches its merge request now.'),
  [ERROR_CODES.GIT_RULES]: stored,
  [ERROR_CODES.REBASE_CONFLICT]: stored,
  [ERROR_CODES.PARENT_TREE_CONFLICT]: stored,
  [ERROR_CODES.BRANCH_IN_USE]: stored,
  [ERROR_CODES.BRANCH_DIVERGED]: stored,
  [ERROR_CODES.CI_NOT_RUN]: stored,
  [ERROR_CODES.TEST_FLAKY]: stored,
  [REASON.ciLogUnavailable]: stored,
  [REASON.ciTimeout]: stored,
  [REASON.stalled]: stored,
  [REASON.loopLimit]: stored,
  [REASON.didNotFit]: stored,
  [ERROR_CODES.PIPELINE_UNFIXED]: says(
    'It waits for you to fix the cause of the failed pipeline job, then press Resume.',
  ),
  [REASON.returned]: says('It waits for you: the run was returned, and it goes on when you press Resume.'),
  [NEEDS_ANSWERS]: says('It waits for you to answer its question.'),
  [REASON.passedOn]: says('It waits for you: its planner passed the stop on.'),
  [ERROR_CODES.SPEND_LIMIT]: says('It waits for you to allow more spend, with Resume or a higher MAX_RUN_USD.'),
  // The ends that fail a run. The cause is said to be outside the run's change only where the code settles it.
  [ERROR_CODES.STEP_FAILED]: says(`The step failed. ${PLANNER_HOLDS} Resume in the step menu tries the step again.`),
  [ERROR_CODES.CHECK_FAILED]: says(`${CHECK_BLOCK_SENTENCE} ${PLANNER_HOLDS}`),
  [ERROR_CODES.INPUT_MISSING]: says(
    `An input the step needs is missing, which is outside the run's change. ${PLANNER_HOLDS} Retry in the step header runs the step again.`,
  ),
  [ERROR_CODES.IMAGE_MISSING]: says(
    `The image the step needs is missing, which is outside the run's change. ${PLANNER_HOLDS} Resume in the step menu tries again once the image exists.`,
  ),
  [ERROR_CODES.WORKSPACE_LOST]: says(
    `The run's workspace was lost, which is outside the run's change. ${PLANNER_HOLDS} Resume in the step menu sets it up again.`,
  ),
};

/** The sentence of a wait from its stored reason, or null for a code with no row in `WAITS`. */
export function waitSentence(reason: StateReason | null | undefined, tasks?: readonly string[]): string | null {
  const entry = reason && Object.hasOwn(WAITS, reason.code) ? WAIT_SENTENCES[reason.code] : undefined;
  return entry && reason ? entry(reason, tasks) : null;
}

/** The sentence of a failed run from its stored reason, or from none: an unlisted code reads as a failed step. */
export function failedSentence(reason: StateReason | null | undefined): string {
  return WAIT_SENTENCES[failedCode(reason?.code)](reason ?? { code: '', message: '' });
}
