import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type DeepPartial, type EntityManager, type Repository } from 'typeorm';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { STEPS } from '../contract/steps/steps';
import { LiveHub } from '../live/live.hub';
import { LIMIT_VISIT } from './kept-figures/figure-writes';
import type { RunEntity, StepStatEntity } from './entities';
import { isWaiting } from './stats/finished';

/**
 * The one writer of a step's status (ARCHITECTURE.md rule 3). A step's status lives in `step_stats.status`: a row with a
 * finish time is a visit, a row without one only holds a status until its visit ends. Every function here is called in the
 * transaction that changed the run or the visit, and returns the steps whose row changed, which the caller tells after
 * the commit with `tellStatuses`. A repeat or an out-of-order write changes nothing and raises nothing.
 */

/** The run facts a status follows: its status, its current step and its active attempt. */
export type StatusFacts = Pick<RunEntity, 'status' | 'currentStep' | 'activeAttempt'>;

/** A run's facts with its id, as a follow writes them. */
type RunFacts = StatusFacts & Pick<RunEntity, 'id'>;

/** A row as a follow reads it: its step, its status, and whether it is a visit. */
interface StepRow {
  step: string;
  status: string;
  finished: boolean;
}

/** The kill reasons of a visit that waits and does not fail: its host did not answer, or a provider limit stopped it. */
const WAIT_KILLS: readonly string[] = [ERROR_CODES.HOST_UNAVAILABLE, LIMIT_VISIT.killReason];

/** The words of a step that is under way: its row is taken only while the run runs at it. */
const LIVE_WORDS: readonly string[] = ['preparing', 'running'];

/** The words of a step that has passed: a passed step whose newest row says one of these keeps it. */
const PASSED_WORDS: readonly string[] = ['done', 'skipped', 'returned'];

/** The run step a step's row belongs to: a reviewer's row belongs to code-review. */
function runStepOf(step: string): string {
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
function isWaitedVisit(row: Pick<StepRow, 'status'> & { killReason: string | null }): boolean {
  return row.status === 'interrupted' && WAIT_KILLS.includes(row.killReason ?? '');
}

/**
 * Stores a finished visit: the unfinished row of its step is dropped and the finished row saved in the same transaction
 * the caller holds, so the finished row takes the id the visit ends with. A visit that waited also gets its unfinished row
 * with the word `visitWord` gives it, so the row holds the word and no reader works it out from the kill reason. The next
 * round that opens turns a reviewer's row into preparing.
 */
export async function storeFinishedVisit(
  stepStats: Repository<StepStatEntity>,
  row: DeepPartial<StepStatEntity>,
): Promise<StepStatEntity> {
  await stepStats
    .createQueryBuilder()
    .delete()
    .where('run_id = :runId AND step = :step AND finished_at IS NULL', { runId: row.runId, step: row.step })
    .execute();
  const saved = await stepStats.save(stepStats.create(row));
  if (row.step !== undefined && isWaitedVisit({ status: row.status ?? '', killReason: row.killReason ?? null })) {
    await stepStats.save(stepStats.create({ runId: row.runId, step: row.step, status: visitWord(row.status ?? '') }));
  }
  return saved;
}

/** The condition that the run runs at a step: its parameter is pushed into `values`, and the clause names it. */
function runAt(step: string, values: unknown[]): string {
  values.push(step);
  return `SELECT 1 FROM runs WHERE id = $1 AND status = 'running' AND current_step = $${values.length}`;
}

/**
 * Sets the unfinished rows of a run to these words in one multi-row upsert. A step that is named twice keeps its last
 * word, since one statement cannot touch a row twice. Returns the steps whose row changed.
 */
async function upsertOpen(
  manager: EntityManager,
  runId: number,
  words: ReadonlyMap<string, string>,
  gateStep: string | null = null,
): Promise<string[]> {
  if (words.size === 0) return [];
  const values: unknown[] = [runId];
  const tuples = [...words].map(([step, status]) => {
    values.push(step, status);
    const at = values.length - 1;
    return `($1::integer, $${at}::text, $${at + 1}::text)`;
  });
  // Gated words are written only while the run runs at the gate step, in the same statement.
  const source =
    gateStep === null
      ? `VALUES ${tuples.join(', ')}`
      : `SELECT v.* FROM (VALUES ${tuples.join(', ')}) AS v(run_id, step, status) WHERE EXISTS (${runAt(gateStep, values)})`;
  const rows: { step: string }[] = await manager.query(
    `INSERT INTO step_stats (run_id, step, status) ${source}
     ON CONFLICT (run_id, step) WHERE finished_at IS NULL
     DO UPDATE SET status = EXCLUDED.status WHERE step_stats.status <> EXCLUDED.status
     RETURNING step`,
    values,
  );
  return rows.map(({ step }) => step);
}

/**
 * Sets one step's unfinished row to a word in one statement. A preparing or running word is written only while the run is
 * running at that step, in the same statement, so a late word of a step the run left changes nothing. Returns whether the
 * row changed.
 */
export async function setOpenStatus(
  manager: EntityManager,
  runId: number,
  step: string,
  status: string,
): Promise<boolean> {
  const gate = LIVE_WORDS.includes(status) ? runStepOf(step) : null;
  const rows = await upsertOpen(manager, runId, new Map([[step, status]]), gate);
  return rows.length > 0;
}

/** Sets the unfinished rows of the listed steps to `again`: a rebase marks the steps that run again. */
export async function setAgain(manager: EntityManager, runId: number, steps: readonly string[]): Promise<string[]> {
  return upsertOpen(manager, runId, new Map(steps.map((step) => [step, 'again'])));
}

/** Removes the unfinished rows of a run, or of the listed steps, in one statement. Returns the steps removed. */
export async function removeOpen(manager: EntityManager, runId: number, steps?: readonly string[]): Promise<string[]> {
  const only = steps ? 'AND step = ANY($2::text[])' : '';
  // A DELETE answers with its rows and their count, as the driver gives an UPDATE or a DELETE.
  const [rows] = await manager.query<[{ step: string }[], number]>(
    `DELETE FROM step_stats WHERE run_id = $1 AND finished_at IS NULL ${only} RETURNING step`,
    steps ? [runId, steps] : [runId],
  );
  return rows.map(({ step }) => step);
}

/**
 * Sets the newest finished visit of each listed reviewer step of a run to done, once the planner rules its finding out:
 * the only write to a finished row. One statement by the run index. Returns the steps whose visit changed. The newest
 * visit is read here, since a visit of this round is not in any stats read before the round.
 */
async function ruleOutReviewers(manager: EntityManager, runId: number, steps: readonly string[]): Promise<string[]> {
  if (steps.length === 0) return [];
  const [rows] = await manager.query<[{ step: string }[], number]>(
    `UPDATE step_stats SET status = 'done' WHERE id IN (
       SELECT DISTINCT ON (step) id FROM step_stats
       WHERE run_id = $1 AND step = ANY($2::text[]) AND finished_at IS NOT NULL ORDER BY step, id DESC
     ) AND status <> 'done' RETURNING step`,
    [runId, steps],
  );
  return rows.map(({ step }) => step);
}

/** The newest row of a step: its word, and whether it is still open (its visit has not finished). */
export interface LatestRow {
  status: string;
  open: boolean;
}

/** The newest row of each step of each run, in one read by the run index. */
export async function latestRows(
  manager: EntityManager,
  runIds: readonly number[],
): Promise<Map<number, Map<string, LatestRow>>> {
  const byRun = new Map(runIds.map((runId) => [runId, new Map<string, LatestRow>()]));
  if (runIds.length === 0) return byRun;
  const rows: { run_id: number; step: string; status: string; open: boolean }[] = await manager.query(
    `SELECT DISTINCT ON (run_id, step) run_id, step, status, finished_at IS NULL AS open FROM step_stats
     WHERE run_id = ANY($1::integer[]) ORDER BY run_id, step, id DESC`,
    [runIds],
  );
  for (const row of rows) {
    byRun.get(Number(row.run_id))?.set(row.step, { status: row.status, open: row.open });
  }
  return byRun;
}

/** The newest status of each step of each run: the words of `latestRows`. */
export async function latestStatuses(
  manager: EntityManager,
  runIds: readonly number[],
): Promise<Map<number, Map<string, string>>> {
  const rows = await latestRows(manager, runIds);
  return new Map(
    [...rows].map(([runId, steps]) => [runId, new Map([...steps].map(([step, row]) => [step, row.status]))]),
  );
}

/** The newest finished visit of each step and the unfinished rows of a run, in one read by the run index. */
async function readRows(manager: EntityManager, runId: number): Promise<StepRow[]> {
  return manager.query(
    `(SELECT DISTINCT ON (step) step, status, TRUE AS finished FROM step_stats
      WHERE run_id = $1 AND finished_at IS NOT NULL ORDER BY step, id DESC)
     UNION ALL
     (SELECT step, status, FALSE AS finished FROM step_stats
      WHERE run_id = $1 AND finished_at IS NULL)`,
    [runId],
  );
}

/** The newest status of each step: its unfinished row when it has one, else its newest visit. */
function newestOf(rows: readonly StepRow[]): Map<string, string> {
  const newest = new Map<string, string>();
  for (const row of rows.filter((item) => item.finished)) newest.set(row.step, row.status);
  for (const row of rows.filter((item) => !item.finished)) newest.set(row.step, row.status);
  return newest;
}

/**
 * The words the run's preparing and running rows settle to, by the newest visit of each step. A row with a visit takes
 * that visit's word; a running row with none failed; a preparing row with none is removed. `except` is the step the run
 * still runs, which keeps its row.
 */
function settledWords(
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

/** Applies settled words: one upsert, then at most one delete of the rows that have nothing to settle to. */
async function applySettled(
  manager: EntityManager,
  runId: number,
  words: Map<string, string>,
  removed: string[],
): Promise<string[]> {
  const changed = await upsertOpen(manager, runId, words);
  const gone = removed.filter((step) => !words.has(step));
  return [...changed, ...(gone.length > 0 ? await removeOpen(manager, runId, gone) : [])];
}

/**
 * Settles the preparing and running rows of a run: each takes the word of its step's newest visit, or fails or is removed
 * when it has none. `except` keeps the row of the step the run still runs. Returns the steps changed.
 */
export async function settleOpen(
  manager: EntityManager,
  runId: number,
  except: string | null = null,
): Promise<string[]> {
  const { words, removed } = settledWords(await readRows(manager, runId), except);
  return applySettled(manager, runId, words, removed);
}

/** Whether a run's status, current step or active attempt differs between two reads of it. */
function movesStatus(before: StatusFacts | null, after: StatusFacts): boolean {
  return (
    before === null ||
    before.status !== after.status ||
    before.currentStep !== after.currentStep ||
    before.activeAttempt !== after.activeAttempt
  );
}

/** Whether a run's status or current step differs between two reads; its active attempt may change without it. */
function movesRun(before: StatusFacts | null, after: StatusFacts): boolean {
  return before === null || before.status !== after.status || before.currentStep !== after.currentStep;
}

/** The steps a run passed over when it moved forward: from the step it left up to the one it moved to, or from the start. */
function passedSteps(before: StatusFacts | null, after: StatusFacts): string[] {
  const from = before === null ? 0 : STEPS.indexOf(before.currentStep as (typeof STEPS)[number]);
  const to = STEPS.indexOf(after.currentStep as (typeof STEPS)[number]);
  return from >= 0 && to > from ? STEPS.slice(from, to) : [];
}

/** Whether a step comes before the run's current step in the flow's order. */
function isPassed(step: string, current: string): boolean {
  const position = STEPS.indexOf(current as (typeof STEPS)[number]);
  const at = STEPS.indexOf(step as (typeof STEPS)[number]);
  return at >= 0 && at < position;
}

/** The words a left step keeps: a passed word, and again for a step the run will run again. */
const KEPT_WORDS: readonly string[] = [...PASSED_WORDS, 'again'];

/**
 * The run's own steps the run is past that read done today: each whose newest row is not kept, on every write, so a visit
 * that ends after the run moved on (a failed plan visit stored while the run is at implement) does not leave its row
 * reading failed. Reviewer rows are left out, since their words belong to the reviewer events.
 */
function leftVisits(rows: readonly StepRow[], current: string): string[] {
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

/** The words of an unfinished row that a move to an earlier step keeps: today's board reads the others as not started. */
const AHEAD_KEPT: readonly string[] = ['again', 'skipped'];

/**
 * The run's own steps ahead of the step a backward move went to, whose unfinished row has no visit behind it and does not
 * read again or skipped. Today's board reads such a step as not started, so its row goes.
 */
function aheadRows(rows: readonly StepRow[], current: string): string[] {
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
function movedBack(before: StatusFacts | null, after: StatusFacts): boolean {
  if (before === null) return false;
  const from = STEPS.indexOf(before.currentStep as (typeof STEPS)[number]);
  const to = STEPS.indexOf(after.currentStep as (typeof STEPS)[number]);
  return from >= 0 && to >= 0 && to < from;
}

/** The word the current step's row takes from the run, unless a stored visit of that step already says it. */
function currentWord(after: StatusFacts, storedVisit?: Pick<StepStatEntity, 'step' | 'status'>): string | null {
  // The done step has a row only once the run is done, and then it reads done.
  if (after.currentStep === 'done') return after.status === 'done' ? 'done' : null;
  if (storedVisit && storedVisit.step === after.currentStep && storedVisit.status === after.status) return null;
  return after.status;
}

/** The steps whose unfinished row reads again: a step that will run again, which a run that ends never runs. */
function againOf(rows: readonly StepRow[]): string[] {
  return rows.filter((row) => !row.finished && row.status === 'again').map((row) => row.step);
}

/**
 * A visit of a passed step that ends while the run stays where it is: only that step's row settles to done, so the current
 * step and its reviewers keep the words their own events wrote.
 */
async function followPassedVisit(
  manager: EntityManager,
  after: RunFacts,
  storedVisit?: Pick<StepStatEntity, 'step' | 'status'>,
): Promise<string[]> {
  if (storedVisit === undefined || !isPassed(storedVisit.step, after.currentStep)) return [];
  const rows = await readRows(manager, after.id);
  const words = new Map<string, string>();
  if (leftVisits(rows, after.currentStep).includes(storedVisit.step)) words.set(storedVisit.step, 'done');
  return applySettled(manager, after.id, words, []);
}

/**
 * Follows a run's write in the transaction that made it: the current step's row takes the run's word, the steps it passed
 * over and that did not pass read done, and the preparing and running rows it left settle. A run that is done removes the
 * rows that read again, since no step of it runs again. A write that changes no status, step or attempt writes only the row of
 * a passed step whose visit ended (see followPassedVisit).
 * Each step appears once in the upsert, and the current step's word wins over a settled one. Returns the steps whose row
 * changed.
 */
export async function followRun(
  manager: EntityManager,
  before: StatusFacts | null,
  after: RunFacts,
  storedVisit?: Pick<StepStatEntity, 'step' | 'status'>,
): Promise<string[]> {
  const passed = storedVisit !== undefined && isPassed(storedVisit.step, after.currentStep);
  if (!movesStatus(before, after) || (passed && !movesRun(before, after))) {
    return followPassedVisit(manager, after, storedVisit);
  }
  const moved = before === null || before.currentStep !== after.currentStep;
  const leaving = moved || after.status !== 'running';
  const rows = leaving ? await readRows(manager, after.id) : [];
  const settled = leaving
    ? settledWords(rows, after.status === 'running' ? after.currentStep : null)
    : { words: new Map<string, string>(), removed: [] as string[] };
  const words = settled.words;
  const ahead = movedBack(before, after) ? aheadRows(rows, after.currentStep) : [];
  for (const step of ahead) words.delete(step);
  const removed = [...settled.removed.filter((step) => !ahead.includes(step)), ...ahead];
  if (after.status === 'done') removed.push(...againOf(rows));
  const newest = newestOf(rows);
  for (const step of passedSteps(before, after)) {
    if (!KEPT_WORDS.includes(newest.get(step) ?? '')) words.set(step, 'done');
  }
  for (const step of leftVisits(rows, after.currentStep)) words.set(step, 'done');
  const current = currentWord(after, storedVisit);
  if (current !== null) words.set(after.currentStep, current);
  return applySettled(manager, after.id, words, removed);
}

/** Tells the live side which steps' rows changed, once for each step, after the transaction that changed them committed. */
export function tellStatuses(live: LiveHub | undefined, key: string, steps: readonly string[]): void {
  for (const step of new Set(steps)) {
    live?.changed({ kind: 'status', key, step });
  }
}

/** The row a reviewer's or the report's status lives on: the report has none of its own, so it is the code-review row. */
function reviewRowOf(step: string): string | null {
  if (!step.startsWith('code-review-')) return null;
  return step === 'code-review-report' ? 'code-review' : step;
}

/**
 * The door the code review writes its statuses through (ARCHITECTURE.md rule 3). Each method is one statement or one
 * transaction, and tells the steps whose row changed once it has committed. A step that is not a reviewer or the report
 * writes nothing here.
 */
@Injectable()
export class StepStatuses {
  constructor(
    @InjectDataSource() private readonly data: DataSource,
    @Optional() private readonly live?: LiveHub,
  ) {}

  /** A reviewer's or the report's start is admitted: its row reads preparing. */
  admit(run: Pick<RunEntity, 'id' | 'key'>, step: string): Promise<void> {
    return this.setReviewRow(run, step, 'preparing');
  }

  /** A reviewer's or the report's agent launches: its row reads running. */
  launched(run: Pick<RunEntity, 'id' | 'key'>, step: string): Promise<void> {
    return this.setReviewRow(run, step, 'running');
  }

  /**
   * A round opens: each working reviewer step reads preparing, the code-review row waits while reviewers work or the
   * report is due, and each kept reviewer step reads the word of its decision (done, or returned) where its newest row
   * differs. Only while the run runs at code-review, so a Stop that lands first changes nothing.
   */
  async openRound(
    run: Pick<RunEntity, 'id' | 'key'>,
    round: { working: readonly string[]; reportDue: boolean; reviewers: readonly { step: string; status: string }[] },
  ): Promise<void> {
    const changed = await this.data.transaction(async (manager) => {
      const words = new Map<string, string>();
      for (const step of round.working) words.set(step, 'preparing');
      if (round.working.length > 0 || round.reportDue) words.set('code-review', 'waiting');
      const newest = round.reviewers.length > 0 ? (await latestStatuses(manager, [run.id])).get(run.id) : undefined;
      for (const { step, status } of round.reviewers) if (newest?.get(step) !== status) words.set(step, status);
      return upsertOpen(manager, run.id, words, 'code-review');
    });
    tellStatuses(this.live, run.key, changed);
  }

  /** Settles the reviewers' rows that have no result: a cut, stopped or failed reviewer. The code-review row keeps its own. */
  async settleReviewers(run: Pick<RunEntity, 'id' | 'key'>): Promise<void> {
    const changed = await this.data.transaction((manager) => settleOpen(manager, run.id, 'code-review'));
    tellStatuses(this.live, run.key, changed);
  }

  /** The planner ruled these reviewers' findings out: their newest visits read done. */
  async ruledOut(run: Pick<RunEntity, 'id' | 'key'>, steps: readonly string[]): Promise<void> {
    if (steps.length === 0) return;
    const changed = await this.data.transaction((manager) => ruleOutReviewers(manager, run.id, steps));
    tellStatuses(this.live, run.key, changed);
  }

  private async setReviewRow(run: Pick<RunEntity, 'id' | 'key'>, step: string, status: string): Promise<void> {
    const row = reviewRowOf(step);
    if (row === null) return;
    const changed = await setOpenStatus(this.data.manager, run.id, row, status);
    tellStatuses(this.live, run.key, changed ? [row] : []);
  }
}
