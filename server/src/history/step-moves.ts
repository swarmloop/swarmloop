import { ERROR_CODES } from '../contract/reasons/error-codes';
import { STEPS } from '../contract/steps/steps';
import type { RunEntity, StepStatEntity } from './entities';
import { LIMIT_VISIT } from './kept-figures/figure-writes';
import { isWaiting } from './stats/finished';

/** The run facts a status follows: its status, its current step and its active attempt. */
export type StatusFacts = Pick<RunEntity, 'status' | 'currentStep' | 'activeAttempt'>;

/** A row as a follow reads it: its step, its status, and whether it is a visit. */
export interface StepRow {
  step: string;
  status: string;
  finished: boolean;
  /** When a visit ended; an unfinished row has none. */
  finishedAt?: string | null;
}

/** The words of a step that has passed: a passed step whose newest row says one of these keeps it. */
const PASSED_WORDS: readonly string[] = ['done', 'skipped', 'returned'];

/** The words a left step keeps: a passed word, and again for a step the run will run again. */
const KEPT_WORDS: readonly string[] = [...PASSED_WORDS, 'again'];

/** The words of an unfinished row that a move to an earlier step keeps: today's board reads the others as not started. */
const AHEAD_KEPT: readonly string[] = ['again', 'skipped'];

/** Whether a word is one a left step keeps. */
export function isKeptWord(word: string): boolean {
  return KEPT_WORDS.includes(word);
}

/** The newest status of each step: its unfinished row when it has one, else its newest visit. */
export function newestOf(rows: readonly StepRow[]): Map<string, string> {
  const newest = new Map<string, string>();
  for (const row of rows.filter((item) => item.finished)) newest.set(row.step, row.status);
  for (const row of rows.filter((item) => !item.finished)) newest.set(row.step, row.status);
  return newest;
}

/** Whether a run's status, current step or active attempt differs between two reads of it. */
export function movesStatus(before: StatusFacts | null, after: StatusFacts): boolean {
  return (
    before === null ||
    before.status !== after.status ||
    before.currentStep !== after.currentStep ||
    before.activeAttempt !== after.activeAttempt
  );
}

/** Whether a run's status or current step differs between two reads; its active attempt may change without it. */
export function movesRun(before: StatusFacts | null, after: StatusFacts): boolean {
  return before === null || before.status !== after.status || before.currentStep !== after.currentStep;
}

/** The steps a run passed over when it moved forward: from the step it left up to the one it moved to, or from the start. */
export function passedSteps(before: StatusFacts | null, after: StatusFacts): string[] {
  const from = before === null ? 0 : STEPS.indexOf(before.currentStep as (typeof STEPS)[number]);
  const to = STEPS.indexOf(after.currentStep as (typeof STEPS)[number]);
  return from >= 0 && to > from ? STEPS.slice(from, to) : [];
}

/** Whether a step comes before the run's current step in the flow's order. */
export function isPassed(step: string, current: string): boolean {
  const position = STEPS.indexOf(current as (typeof STEPS)[number]);
  const at = STEPS.indexOf(step as (typeof STEPS)[number]);
  return at >= 0 && at < position;
}

/**
 * The run's own steps the run is past that read done today: each whose newest row is not kept, on every write, so a visit
 * that ends after the run moved on (a failed plan visit stored while the run is at implement) does not leave its row
 * reading failed. Reviewer rows are left out, since their words belong to the reviewer events.
 */
export function leftVisits(rows: readonly StepRow[], current: string): string[] {
  const own = STEPS as readonly string[];
  const visited = new Set(rows.filter((row) => row.finished).map((row) => row.step));
  const position = own.indexOf(current);
  return [...newestOf(rows)]
    .filter(
      ([step, status]) =>
        step !== current &&
        own.includes(step) &&
        !KEPT_WORDS.includes(status) &&
        (visited.has(step) || own.indexOf(step) < position),
    )
    .map(([step]) => step);
}

/**
 * The run's own steps ahead of the step a backward move went to, whose unfinished row has no visit behind it and does not
 * read again or skipped. Today's board reads such a step as not started, so its row goes.
 */
export function aheadRows(rows: readonly StepRow[], current: string): string[] {
  const own = STEPS as readonly string[];
  const position = own.indexOf(current);
  const visited = new Set(rows.filter((row) => row.finished).map((row) => row.step));
  return rows
    .filter(
      (row) =>
        !row.finished && own.indexOf(row.step) > position && !visited.has(row.step) && !AHEAD_KEPT.includes(row.status),
    )
    .map((row) => row.step);
}

/** Whether a run's move went to a step earlier in STEPS than the one it left. */
export function movedBack(before: StatusFacts | null, after: StatusFacts): boolean {
  if (before === null) return false;
  const from = STEPS.indexOf(before.currentStep as (typeof STEPS)[number]);
  const to = STEPS.indexOf(after.currentStep as (typeof STEPS)[number]);
  return from >= 0 && to >= 0 && to < from;
}

/** The kill reasons of a visit that waits and does not fail: its host did not answer, or a provider limit stopped it. */
const WAIT_KILLS: readonly string[] = [ERROR_CODES.HOST_UNAVAILABLE, LIMIT_VISIT.killReason];

/** The words of a step that is under way: its row is taken only while the run runs at it. */
export const LIVE_WORDS: readonly string[] = ['preparing', 'running'];

/** The run step a step's row belongs to: a reviewer's row belongs to code-review. */
export function runStepOf(step: string): string {
  return step.startsWith('code-review-') ? 'code-review' : step;
}

/**
 * The word a finished visit's status reads on the board, with the decision of a reviewer left out: a failed visit is
 * failed, a visit that waits (waiting, returned or a provider limit) is waiting, and any other is done.
 */
export function visitWord(status: string): string {
  if (status === 'failed' || status === 'blocked') return 'failed';
  return isWaiting(status) || status === LIMIT_VISIT.status ? 'waiting' : 'done';
}

/** The word a settled row takes from the newest visit of its step: returned stays returned, any other is the visit's word. */
function settledWord(visitStatus: string): string {
  return visitStatus === 'returned' ? 'returned' : visitWord(visitStatus);
}

/** Whether a finished visit waited: its host did not answer, or a provider limit stopped it. Such a visit is interrupted. */
export function isWaitedVisit(row: Pick<StepRow, 'status'> & { killReason: string | null }): boolean {
  return row.status === 'interrupted' && WAIT_KILLS.includes(row.killReason ?? '');
}

/**
 * The words the run's preparing and running rows settle to, by the newest visit of each step. A row with a visit takes
 * that visit's word; a running row with none failed; a preparing row with none is removed. `except` is the step the run
 * still runs, which keeps its row.
 */
export function settledWords(
  rows: readonly StepRow[],
  except: string | null,
): { words: Map<string, string>; removed: string[] } {
  const visits = new Map<string, StepRow>();
  for (const row of rows.filter((item) => item.finished)) visits.set(row.step, row);
  const words = new Map<string, string>();
  const removed: string[] = [];
  for (const row of rows) {
    if (row.finished || row.step === except || !LIVE_WORDS.includes(row.status)) continue;
    const visit = visits.get(row.step);
    if (visit !== undefined) {
      words.set(row.step, settledWord(visit.status));
    } else if (row.status === 'running') words.set(row.step, 'failed');
    else removed.push(row.step);
  }
  return { words, removed };
}

/** The word the current step's row takes from the run, unless a stored visit of that step already says it. */
export function currentWord(after: StatusFacts, storedVisit?: Pick<StepStatEntity, 'step' | 'status'>): string | null {
  // The done step has a row only once the run is done, and then it reads done.
  if (after.currentStep === 'done') return after.status === 'done' ? 'done' : null;
  if (storedVisit && storedVisit.step === after.currentStep && storedVisit.status === after.status) return null;
  // The code review prepares its round before its report launches: the row reads running only once the report does.
  if (after.currentStep === 'code-review' && after.status === 'running') return 'preparing';
  return after.status;
}

/** The steps whose unfinished row reads again: a step that will run again, which a run that ends never runs. */
export function againOf(rows: readonly StepRow[]): string[] {
  return rows.filter((row) => !row.finished && row.status === 'again').map((row) => row.step);
}

/** The word the current step's row reads while the server holds the run; none when a held run's step is not written so. */
export function heldWord(after: StatusFacts, held: boolean): string | null {
  const reads = held && after.status !== 'done' && after.currentStep !== 'done' && after.currentStep !== 'code-review';
  return reads ? 'running' : null;
}
