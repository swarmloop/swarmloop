import { STEPS } from '../contract/steps/steps';
import type { RunEntity } from './entities';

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
