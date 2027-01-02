import type { DocumentEntity, StepStatEntity } from '../../../history/entities';
import { isWaiting } from '../../../history/stats/finished';
import type { RunRow } from '../../../history/runs/reads/listed-runs';
import { countedVisits, isLoopStep, loopMark } from '../../../core/errors/pipeline-result';
import { isReturned, liveState, storedState, type LiveFacts } from '../../../history/run-state';
import { ERROR_CODES, SUBTASK_WAIT_CODES } from '../../../contract/reasons/error-codes';
import { isRendererWait } from '../../../contract/reasons/renderer-words';
import { REASON } from '../../../contract/states/run-state';
import { actionsFor } from '../../../contract/commands/run-actions';
import { awaitedTasks, blockedOnPerson, heldByPlanner, waitsOnMerge } from '../../../contract/states/waits';
import { isSubtask, parseSubtasks, statusLine, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { RunAction, RunOutcome, RunState, StateReason } from '../../../contract/states/run-state';
import type { FlowItem, FlowView } from '../../../contract/api';
import type { RunDependencyChip } from '../../../contract/views/run-brief';
import { parkedConflictIn } from '../../../pipeline/commands/parked-conflict';
import { latest } from '../status';
import { resultLine } from '../../../contract/reasons/event-text';
import { readRecord } from '../../../steps/shared/questions/epic-copies';
import { holdingPlanners } from '../../../steps/shared/questions/question-holds';
import type { Planner } from '../../../contract/steps/subtask';
import { failedSentence, waitSentence } from './wait-sentences';

/** The honest state of the run and what the server allows in it. */
export function stateView(
  run: RunRow,
  live: LiveFacts,
  stored: { parkedConflict?: boolean } = {},
): { state: RunState; reason: StateReason | null; outcome: RunOutcome | null; actions: RunAction[] } {
  const { state, reason, outcome } = liveState(run, live);
  return { state, reason, outcome, actions: actionsFor(state, reason?.code ?? null, { ...stored, outcome }) };
}

export function resumeState(
  run: RunRow,
  open: FlowItem[],
  stored: { parkedConflict?: boolean } = {},
  live: LiveFacts = {},
): FlowView['resume'] {
  const { state, reason, actions } = stateView(run, live, stored);
  if (waitsOnMerge(state, reason)) {
    return 'done';
  }
  if (state === 'working') {
    return 'running';
  }
  if (blockedOnPerson(state, reason)) {
    return actions.includes('resume') ? 'ready' : 'blocked';
  }
  if (open.some((item) => item.answer.trim() === '')) {
    return 'need-answers';
  }
  return 'ready';
}

export function withSkip(said: string, step: string, skip: string | null): string {
  const note = skip?.trim() ?? '';
  if (!note || step === 'commit') {
    return said;
  }
  return `${note} ${said}`;
}

function doneSentence(run: RunRow): string {
  const { outcome } = storedState(run);
  if (outcome === 'merged') return 'This run is merged: its merge request is in the target branch.';
  if (outcome === 'closed')
    return 'This run is closed: its merge request was closed without a merge. Replay starts it again.';
  return 'This run is done: its merge request is ready to merge.';
}

const OUTAGE_NAMES: Record<string, string> = {
  [ERROR_CODES.HOST_UNAVAILABLE]: 'A host did not answer.',
  [ERROR_CODES.CI_NOT_STARTED]: 'The host has not started CI for the commit.',
  [ERROR_CODES.DOCKER_UNAVAILABLE]: 'Docker did not answer.',
};

/** The sentence of an outage wait: its own words when it waits on the renderer, else what did not answer and when it is tried again. */
function outageSentence(reason: StateReason): string {
  if (reason.code === ERROR_CODES.DOCKER_UNAVAILABLE && isRendererWait(reason.message)) {
    return `${reason.message.charAt(0).toUpperCase()}${reason.message.slice(1)}. Resume tries now.`;
  }
  const when = reason.retryAt ? ` at ${reason.retryAt}` : '';
  return `${OUTAGE_NAMES[reason.code]} The step is tried again by itself${when}. Resume tries now.`;
}

/** The next step a person takes, in words, from the actions the run offers. */
function nextWords(actions: RunAction[]): string {
  return actions.includes('resume') ? 'Resume tries the step again' : 'Replay runs the step again';
}

/** What happens next for the codes that carry their own next step, or null for any other. */
function codeSentence(run: RunRow, maxReturns: number): string | null {
  const { state, reason, outcome } = storedState(run);
  if (state === 'stopped' && reason) return reason.message;
  if (state === 'waiting' && reason && reason.code in OUTAGE_NAMES) return outageSentence(reason);
  if (outcome === 'skipped' && reason) return reason.message;
  if (!blockedOnPerson(state, reason) || !reason) return null;
  if (reason.code === REASON.loopLimit) {
    return `Automatic retries stopped after ${maxReturns} attempts. Resume starts another.`;
  }
  if (reason.code === ERROR_CODES.SPEND_LIMIT) {
    return 'The run spent as much as MAX_RUN_USD allows. Resume runs the step past the limit; a higher MAX_RUN_USD lets the run go on by itself.';
  }
  if (reason.code === ERROR_CODES.PIPELINE_UNFIXED) {
    return 'The failed pipeline job failed twice on the same commit and the agent changed nothing. Check the CI settings, the secrets, or a failure outside the change, then Resume.';
  }
  return null;
}

/** What a run that ends blocked says: its own words for a parked conflict, a failed check, a stop its planner passed on, a blocked part, or else what its planner holds. */
function blockedSentence(run: RunRow, parkedConflict: boolean): string {
  const code = storedState(run).reason?.code;
  if (code === ERROR_CODES.REBASE_CONFLICT && parkedConflict) {
    return 'The rebase stopped at a conflict with the base branch. Resume has the implement agent resolve it; checks and code review judge the resolution, then the open tasks move onto the resolved branch.';
  }
  const next = nextWords(stateView(run, {}, { parkedConflict }).actions);
  if (code === REASON.passedOn) {
    return `The planner passed this run on to you. Its reason is below; once the cause is fixed, ${next}.`;
  }
  if (code === ERROR_CODES.SUBTASK_BLOCKED) {
    return `A part of this run is blocked, and its planner holds the part. ${next}.`;
  }
  return `${next}; the reason below says what stopped it.`;
}

/** A run that cannot go on by itself: a wait on its planner or a person. */
function endsBlocked(run: RunRow): boolean {
  const { state, reason: ended } = storedState(run);
  return blockedOnPerson(state, ended);
}

/**
 * The sentence of a run that stops: its code's own next step, else what a run that ends blocked says. A waiting run its
 * planner holds starts with its wait's sentence, the stored message that names the holder. Null for a run that goes on by itself.
 */
function stopSentence(run: RunRow, maxReturns: number, documents: DocumentEntity[]): string | null {
  const { state, reason } = storedState(run);
  const text =
    codeSentence(run, maxReturns) || (endsBlocked(run) ? blockedSentence(run, parkedConflictIn(documents, run)) : null);
  if (!text) {
    return null;
  }
  return state === 'waiting' && heldByPlanner(state, reason) ? `${waitSentence(reason)} ${text}` : text;
}

/** What a run says by its status alone: the end of a failed run, a done run, a running step. Null for any other status. */
function statusSentence(run: RunRow): string | null {
  if (run.status === 'failed') return failedSentence(storedState(run).reason);
  if (run.status === 'done') return doneSentence(run);
  if (run.status === 'running') return 'This step is running. The output is below.';
  return null;
}

const PLANNER_NAMES: Record<Planner, string> = { epic: "The epic's planner", backlog: "The backlog's planner" };

/** The planners that hold the questions, in words: `The epic's planner and the backlog's planner`. */
function plannerNames(planners: Planner[]): string {
  return planners
    .map((planner, at) => (at === 0 ? PLANNER_NAMES[planner] : PLANNER_NAMES[planner].replace('The', 'the')))
    .join(' and ');
}

function recordOf(documents: DocumentEntity[]) {
  return readRecord(latest(documents, 'question_record') ?? undefined);
}

/** What a run says while questions are open or a picture entry stands: who holds them, or that the person must answer. Null when neither. */
function plannerHoldSentence(run: RunRow, open: FlowItem[], documents: DocumentEntity[]): string | null {
  const questions = open.filter((item) => item.kind === 'question');
  if (questions.length > 0) {
    if (!questions.every((item) => item.holder)) return 'Answer the open questions before the run continues.';
    const named = plannerNames(holdingPlanners(questions, recordOf(documents)));
    return `${named} ${named.includes(' and ') ? 'have' : 'has'} the open questions. You can still answer them here.`;
  }
  const asked = run.status === 'waiting' && storedState(run).reason?.code === REASON.asksPlanner;
  const pictures = asked ? holdingPlanners([], recordOf(documents)) : [];
  return pictures.length > 0 ? `${plannerNames(pictures)} has this part's question.` : null;
}

export function sentence(
  run: RunRow,
  open: FlowItem[],
  documents: DocumentEntity[],
  stats: StepStatEntity[],
  maxReturns: number,
  dependsOn: readonly RunDependencyChip[] = [],
): string {
  const stop = stopSentence(run, maxReturns, documents);
  if (stop) {
    return stop;
  }
  if (run.status === 'waiting' && isLoopStep(run.currentStep)) {
    const visits = countedVisits(stats, run.currentStep, loopMark(latest(documents, 'loop_mark')));
    if (visits >= maxReturns) {
      return `Automatic retries stopped after ${maxReturns} attempts. Resume starts another.`;
    }
  }
  const byStatus = statusSentence(run);
  if (byStatus) {
    return byStatus;
  }
  const held = spendHold(run, documents, stats);
  if (held) {
    return held;
  }
  if (open.some((item) => item.kind === 'paste')) {
    return 'A link still needs a pasted body before the run can continue.';
  }
  const holders = plannerHoldSentence(run, open, documents);
  if (holders) {
    return holders;
  }
  const waits = waitingSentence(run, documents, dependsOn);
  if (waits) {
    return waits;
  }
  if (run.currentStep === 'commit' && run.status === 'waiting') {
    return 'Resume stages the paths below and pushes the feature branch.';
  }
  if (run.currentStep === 'prepare') {
    return 'The next continuation prepares the worktrees.';
  }
  if (run.currentStep === 'implement' && run.status === 'waiting') {
    const returned = isReturned(run);
    return returned
      ? 'The next continuation returns to implementation.'
      : 'The next continuation implements the approved plan.';
  }
  return `The next continuation continues at ${run.currentStep}.`;
}

/**
 * A part that waits for a sibling is told by the sibling its reason names. A run that is no part waits in
 * `SUBTASK_WAITING` for its own parts, with its status line as the reason, so it reads as waiting for its parts.
 */
function ownWait(run: RunRow, reason: StateReason): StateReason {
  const forParts = reason.code === ERROR_CODES.SUBTASK_WAITING && !isSubtask(run);
  return forParts ? { ...reason, code: ERROR_CODES.SUBTASKS_RUNNING } : reason;
}

/** What a waiting run says: the sentence of its wait, and for a split run that waits for its subtasks their counts after it. Null for a run with no wait. */
function waitingSentence(
  run: RunRow,
  documents: DocumentEntity[],
  dependsOn: readonly RunDependencyChip[],
): string | null {
  if (run.status !== 'waiting') return null;
  const { reason } = storedState(run);
  const tasks = awaitedTasks(reason?.code, dependsOn).map((task) => task.slug || task.key);
  const said = waitSentence(reason && ownWait(run, reason), tasks);
  if (!said || !reason) return null;
  if (!SUBTASK_WAIT_CODES.some((code) => code === reason.code)) return said;
  const subtasks = parseSubtasks(latest(documents, SUBTASKS_KIND));
  return subtasks.length > 0 ? `${said} Waiting for subtasks: ${statusLine(subtasks)}` : said;
}

/** The spend note holds a waiting run only while its step has not waited, failed or run since: that visit was a later resume. */
function spendHold(run: RunRow, documents: DocumentEntity[], stats: StepStatEntity[]): string | null {
  if (run.status !== 'waiting') {
    return null;
  }
  const note = latest(documents, 'spend')?.trim() || null;
  const last = [...stats].reverse().find((item) => item.step === run.currentStep)?.status ?? null;
  return isWaiting(last) || last === 'failed' || last === 'running' ? null : note;
}

/** The documents of the step the run is on: those of its latest visit, or all of them when it has none. */
function stepDocuments(run: RunRow, documents: DocumentEntity[], stats: StepStatEntity[]): DocumentEntity[] {
  const stat = [...stats].reverse().find((item) => item.step === run.currentStep);
  return stat ? documents.filter((document) => document.stepStatId === stat.id) : documents;
}

/** The log of the step the run is on: its residual or error, with the kill reason of the step in front. */
function stepLog(run: RunRow, documents: DocumentEntity[], stats: StepStatEntity[]): string | null {
  const stat = [...stats].reverse().find((item) => item.step === run.currentStep);
  const kind =
    run.currentStep === 'code-review' ? 'review_residual' : run.currentStep === 'pipeline' ? 'pipeline_log' : null;
  const current = stepDocuments(run, documents, stats);
  const residual = (kind ? latest(current, kind) : null) ?? latest(current, 'error');
  const text = residual?.trim() || null;
  const head = stat?.killReason ?? null;
  if (text && head) {
    return `${head}\n${text}`;
  }
  return text ?? head;
}

/**
 * The reason a stopped run shows, or a waiting run its planner passed on: the planner's message, then the step's log.
 * A failed run shows its `failure` line instead, so its whole text is never the reason.
 */
export function reason(run: RunRow, documents: DocumentEntity[], stats: StepStatEntity[]): string | null {
  const { state, reason: held, outcome } = storedState(run);
  if (run.status === 'failed' || (run.status !== 'stopped' && !blockedOnPerson(state, held))) {
    return null;
  }
  if (outcome === 'skipped') return null;
  const log = stepLog(run, documents, stats);
  if (state !== 'waiting' || held?.code !== REASON.passedOn) {
    return log;
  }
  return log ? `${held.message}\n${log}` : held.message;
}

/** The lines of a text. */
const linesOf = (text: string | null | undefined): number => (text?.trim() ? text.trim().split('\n').length : 0);

/**
 * What a failed run shows of its end: the first line of its stored reason, or of the step's log when none is stored, and
 * how many lines the whole leaves out. The whole stays in the step's documents. Undefined for a run that did not fail or says nothing.
 */
export function failure(run: RunRow, documents: DocumentEntity[], stats: StepStatEntity[]): FlowView['failure'] {
  const { state, reason: stored } = storedState(run);
  if (state !== 'failed') return undefined;
  const log = stepLog(run, documents, stats);
  const current = stepDocuments(run, documents, stats);
  const written = latest(current, 'error');
  const line = resultLine(stored?.message || log || '');
  if (!line) return undefined;
  const whole = Math.max(linesOf(stored?.message), linesOf(written), linesOf(log));
  return { line, leftOut: Math.max(0, whole - 1) };
}
