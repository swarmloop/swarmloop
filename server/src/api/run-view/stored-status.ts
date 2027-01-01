import type { DocumentEntity, StepStatEntity } from '../../history/entities';
import type { LatestRow } from '../../history/step-status';
import { PHASES } from './run-view.types';
import { STEPS, REVIEW_STEPS, pipelineStepOf } from '../../contract/steps/steps';
import { storedReview, storedReviewers } from '../../agent-result/stored-review';
import { decisionStatus } from './flow/chips';
import { lastOutcome } from './flow/last-outcome';
import { isLoopStep } from '../../core/errors/pipeline-result';

/**
 * The reading of the run page from the stored step statuses (ARCHITECTURE.md rule 3). The words of the board, the panel
 * and the bar come from the newest row of each step, from `latestRows` of history/step-status.ts. The visit lists come
 * from the finished visit rows. The reviewers shown and a reviewer's decision come from the round's stored documents,
 * and the live visit from the newest row's open flag and the run's own status and current step. The caller makes the
 * one status query, `latestRows`, for all the run ids it shows.
 */

/** The word of a step with no row: it has not started. */
const IDLE = 'idle';

/** The words of a reviewer row that say it is under way: it takes a place in the open round's reviewers. */
const OPEN_REVIEWER_WORDS: readonly string[] = ['preparing', 'running'];

/** The words a step's row reads while its launched visit is live in the run's current step; a preparing row has no visit yet. */
const LIVE_STEP_WORDS: readonly string[] = ['running', 'waiting'];

/** The run's own steps in board order, without the reviewers, which come from the round. */
const OWN_BOARD_STEPS: readonly string[] = PHASES.filter((phase) => phase.phase !== 'code-review').flatMap(
  (phase) => phase.steps as string[],
);

/** The visit word of a visit that a process died on: a person reads it as interrupted. */
const PROCESS_DIED = 'process died';

/** The run facts the visit list reads: the run's status and its current step. */
interface RunPosition {
  status: string;
  currentStep: string;
}

/** The reading of one run: its board, each step's visit words, the last outcome of each step reading again, and the bar. */
interface StoredReading {
  board: Map<string, string>;
  visits: Map<string, string[]>;
  outcomes: Map<string, string>;
  bar: { done: number; running: number; waiting: number; blocked: number };
}

/** The word of each step: its newest row's word, which a waited step's row already holds (history/step-status.ts). */
function wordsOf(latest: ReadonlyMap<string, LatestRow>): Map<string, string> {
  return new Map([...latest].map(([step, row]) => [step, row.status]));
}

/** The reviewer steps a round shows: the stored reviewers, with those whose row reads preparing or running opened. */
function shownReviewerSteps(latest: ReadonlyMap<string, LatestRow>, documents: readonly DocumentEntity[]): string[] {
  const opened = REVIEW_STEPS.filter((step) => OPEN_REVIEWER_WORDS.includes(latest.get(step)?.status ?? '')).map(
    (step) => step.slice('code-review-'.length),
  );
  return storedReviewers([...documents], opened).map((reviewer) => `code-review-${reviewer}`);
}

/**
 * The board: each step and reviewer holds its stored word, or idle with no row. The report is the `code-review` row, so it
 * has no row of its own. Board order: the run's own steps, the reviewers shown, then the report.
 */
function boardWords(words: ReadonlyMap<string, string>, reviewers: readonly string[]): Map<string, string> {
  const board = new Map<string, string>();
  for (const step of [...OWN_BOARD_STEPS, ...reviewers, 'code-review']) {
    board.set(step, words.get(step) ?? IDLE);
  }
  return board;
}

/**
 * Whether the report card has started: the run runs at code review, or a report or a reviewer decision is stored. The
 * code-review row is the word of the whole step, not proof that a report exists.
 */
function reportStarted(documents: readonly DocumentEntity[], run: RunPosition): boolean {
  const atReview = run.status === 'running' && run.currentStep === 'code-review';
  const decided =
    documents.some((document) => document.kind === 'review_report') ||
    storedReviewers([...documents]).some((reviewer) => Boolean(storedReview(reviewer, [...documents])?.decision));
  return atReview || decided;
}

/**
 * The report card's word: a report that has not started reads idle, as the run page reads it, unless the run is past code
 * review and the word is failed or returned. Any other word is the stored code-review status.
 */
function reportWord(word: string | undefined, documents: readonly DocumentEntity[], run: RunPosition): string {
  const stored = word ?? IDLE;
  if (reportStarted(documents, run)) return stored;
  const steps: readonly string[] = STEPS;
  const past = steps.indexOf(run.currentStep) > steps.indexOf('code-review');
  return past && (stored === 'failed' || stored === 'returned') ? stored : IDLE;
}

/** The word of the panel's heading: the board word of its step. */
export function panelHeading(board: ReadonlyMap<string, string>, step: string): string {
  return board.get(step) ?? IDLE;
}

/** The word a finished visit shows: a process that died is interrupted, and any other its stored status. */
function visitWord(stat: Pick<StepStatEntity, 'status' | 'killReason'>): string {
  return stat.killReason === PROCESS_DIED ? 'interrupted' : stat.status;
}

/**
 * Whether a step's visit is live: the run runs at that step and the newest row of the step is open and under way. A
 * reviewer's row that waits for its host or its round has no live visit: only a running reviewer has one.
 */
function visitLive(name: string, row: LatestRow | undefined, run: RunPosition): boolean {
  const liveWords = name.startsWith('code-review-') ? ['running'] : LIVE_STEP_WORDS;
  return (
    run.status === 'running' &&
    pipelineStepOf(name) === run.currentStep &&
    row !== undefined &&
    row.open &&
    liveWords.includes(row.status)
  );
}

/**
 * The words of a reviewer's visit list when the reviewer has no row of its own: each code-review visit that holds its
 * document reads the word of that reviewer's stored decision, or the visit's own status when no decision is stored.
 */
function reviewerVisitWords(
  stats: readonly StepStatEntity[],
  documents: readonly DocumentEntity[],
  reviewer: string,
): string[] {
  const holding = stats.filter((stat) => stat.step === 'code-review');
  return holding
    .filter((stat) =>
      documents.some((document) => document.stepStatId === stat.id && document.kind === `review_${reviewer}`),
    )
    .map((stat) => {
      const visitDocuments = documents.filter((document) => document.stepStatId === stat.id);
      const decision = storedReview(reviewer, visitDocuments)?.decision ?? null;
      return decisionStatus(decision, stat.status);
    });
}

/**
 * The visit list of one step as the panel shows it: its finished rows, then its live visit as running. A reviewer with no
 * row of its own lists the code-review visits that hold its document, and has no live visit of its own.
 */
function visitsOf(
  name: string,
  stats: readonly StepStatEntity[],
  documents: readonly DocumentEntity[],
  row: LatestRow | undefined,
  run: RunPosition,
): string[] {
  const own = stats.filter((stat) => stat.step === name);
  const words =
    name.startsWith('code-review-') && own.length === 0
      ? reviewerVisitWords(stats, documents, name.slice('code-review-'.length))
      : own.map(visitWord);
  return visitLive(name, row, run) ? [...words, 'running'] : words;
}

/**
 * The last outcome of a step that reads again, as the card shows it: the word of its newest finished visit, or the sent-back
 * sentence when that visit sent work back (flow/last-outcome.ts). Any other word has none.
 */
function lastOutcomeOf(
  name: string,
  word: string | undefined,
  stats: readonly StepStatEntity[],
  sentBack: SentBack,
): string | null {
  const own = stats.filter((stat) => stat.step === name);
  if (word !== 'again' || own.length === 0) return null;
  const before = visitWord(own[own.length - 1]);
  // A visit that stopped without an outcome (it waited, or its process died) did not start over: the run's recorded
  // send-back sentence when it has one, else it says it waited.
  // Only a loop step, which can send work back, says a sentence; any other waited step says waited.
  const stopped = before === 'waiting' || before === 'interrupted';
  if (stopped) return (isLoopStep(name) ? sentBack(name) : undefined) ?? 'waited';
  return lastOutcome(word, before, () => sentBack(name)).lastOutcome ?? null;
}

/** The runs-list bar's word of one step: done and skipped count as done, preparing and running as running, failed as blocked. */
function barKind(word: string): 'done' | 'running' | 'blocked' | 'waiting' {
  if (word === 'done' || word === 'skipped') return 'done';
  if (word === 'preparing' || word === 'running') return 'running';
  if (word === 'failed') return 'blocked';
  return 'waiting';
}

/**
 * The runs-list bar: over the run's steps without done, with code-review counted once. Every step with no row is waiting.
 */
function barOf(words: ReadonlyMap<string, string>): StoredReading['bar'] {
  const bar = { done: 0, running: 0, waiting: 0, blocked: 0 };
  for (const step of STEPS) {
    if (step === 'done') continue;
    bar[barKind(words.get(step) ?? IDLE)] += 1;
  }
  return bar;
}

/** The sentence the run recorded for a step that went back, from flow/flow.ts sentBackSentence. */
type SentBack = (step: string) => string | undefined;

/** The whole reading of a run from its rows: the newest row of each step, the finished visits and the documents. */
export function storedReading(
  latest: ReadonlyMap<string, LatestRow>,
  stats: readonly StepStatEntity[],
  documents: readonly DocumentEntity[],
  run: RunPosition,
  sentBack: SentBack = () => undefined,
): StoredReading {
  const words = wordsOf(latest);
  const boardOfWords = new Map(words);
  boardOfWords.set('code-review', reportWord(words.get('code-review'), documents, run));
  const board = boardWords(boardOfWords, shownReviewerSteps(latest, documents));
  const visits = new Map<string, string[]>();
  const outcomes = new Map<string, string>();
  for (const [name, word] of board) {
    visits.set(name, visitsOf(name, stats, documents, latest.get(name), run));
    const outcome = lastOutcomeOf(name, word, stats, sentBack);
    if (outcome !== null) outcomes.set(name, outcome);
  }
  return { board, visits, outcomes, bar: barOf(words) };
}
