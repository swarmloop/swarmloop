import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type DeepPartial, type EntityManager, type Repository } from 'typeorm';
import { LiveHub } from '../live/live.hub';
import { heldKeys, isHeld } from './held-runs';
import { hasReviewVerdict } from './documents/review-verdict';
import type { RunEntity, StepStatEntity } from './entities';
import { stepsAwaitingRebase } from './documents/rebase-steps';
import {
  aheadRows,
  againOf,
  currentWord,
  heldWord,
  isKeptWord,
  isPassed,
  isWaitedVisit,
  leftVisits,
  LIVE_WORDS,
  movedBack,
  movesRun,
  movesStatus,
  newestOf,
  passedSteps,
  runStepOf,
  settledWords,
  visitWord,
  type StatusFacts,
  type StepRow,
} from './step-moves';

export type { StatusFacts };

/** The newest row of a step: its word, and whether it is still open (its visit has not finished). */
export interface LatestRow {
  status: string;
  open: boolean;
}

/** The newest row of each step of each run, in one read by the run index. */
async function latestRows(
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

/** The newest status of each step of each run: the words of `latestRows`. The runs list reads the runs it shows with it, in one query. */
export async function latestStatuses(
  manager: EntityManager,
  runIds: readonly number[],
): Promise<Map<number, Map<string, string>>> {
  const rows = await latestRows(manager, runIds);
  return new Map(
    [...rows].map(([runId, steps]) => [runId, new Map([...steps].map(([step, row]) => [step, row.status]))]),
  );
}

/**
 * The one writer of a step's status (ARCHITECTURE.md rule 3). A step's status lives in `step_stats.status`: a row with a
 * finish time is a visit, a row without one only holds a status until its visit ends. Every function here is called in the
 * transaction that changed the run or the visit, and returns the steps whose row changed, which the caller tells after
 * the commit with `tellStatuses`. A repeat or an out-of-order write changes nothing and raises nothing.
 */

/** A run's facts with its id, as a follow writes them. */
type RunFacts = StatusFacts & Pick<RunEntity, 'id' | 'key'>;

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
  if (row.runId !== undefined && row.step !== undefined) await keepRunning(stepStats.manager, row.runId, row.step);
  return saved;
}

/**
 * Writes the unfinished row of a run's current step in one statement: the word is `running` while the server holds the run
 * and the run's stored status once it lets go. Nothing is written for a done run, for code review or for a reviewer.
 * `match` picks the run and its parameters come first in `params`. Returns the steps whose row changed.
 */
async function upsertCurrent(
  manager: EntityManager,
  match: string,
  params: unknown[],
  word: string,
): Promise<string[]> {
  const rows: { step: string }[] = await manager.query(
    `INSERT INTO step_stats (run_id, step, status)
     SELECT r.id, r.current_step, ${word} FROM runs r
     WHERE ${match} AND r.status <> 'done' AND r.current_step NOT IN ('done', 'code-review')
     ON CONFLICT (run_id, step) WHERE finished_at IS NULL
     DO UPDATE SET status = EXCLUDED.status WHERE step_stats.status <> EXCLUDED.status
     RETURNING step`,
    params,
  );
  return rows.map(({ step }) => step);
}

/** The server takes a run (`held`) or lets it go: its current step reads running, or the run's stored status. */
export function writeHeldRow(manager: EntityManager, key: string, held: boolean): Promise<string[]> {
  return upsertCurrent(manager, 'r.key = $1', [key, held], `CASE WHEN $2::boolean THEN 'running' ELSE r.status END`);
}

/** A write of a held run that would leave its current step's row with another word puts running back; others change nothing. */
export async function keepHeldRunning(manager: EntityManager, key: string): Promise<string[]> {
  return isHeld(manager, key) ? writeHeldRow(manager, key, true) : [];
}

/** A visit of the run's current step ended while the server holds the run: the step's row reads running again. */
async function keepRunning(manager: EntityManager, runId: number, step: string): Promise<void> {
  const keys = heldKeys(manager);
  if (keys.length === 0 || step.startsWith('code-review')) return;
  await upsertCurrent(
    manager,
    'r.id = $1 AND r.current_step = $2 AND r.key = ANY($3::text[])',
    [runId, step, keys],
    `'running'`,
  );
}

/**
 * After a restart no run is held: the open running row of a run's current step that is no longer running reads the
 * run's status. One statement by IDX_step_stats_running; a run held by a drive of this server keeps its row.
 */
export async function settleStaleRunning(manager: EntityManager): Promise<void> {
  await manager.query(
    `UPDATE step_stats s SET status = r.status FROM runs r
     WHERE s.run_id = r.id AND s.finished_at IS NULL AND s.status = 'running' AND s.step = r.current_step
       AND r.status NOT IN ('running', 'done') AND r.current_step <> 'code-review' AND r.key <> ALL($1::text[])`,
    [heldKeys(manager)],
  );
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
  const [rows] = await manager.query<[{ id: number; step: string }[], number]>(
    `DELETE FROM step_stats WHERE run_id = $1 AND finished_at IS NULL ${only} RETURNING step`,
    steps ? [runId, steps] : [runId],
  );
  return rows.map(({ step }) => step);
}

/**
 * Sets the newest finished visit of each listed reviewer step of a run to done, once the planner rules its finding out:
 * the only write to a finished row. One statement by the run index. Returns the rows that changed, each with its step and id. The newest
 * visit is read here, since a visit of this round is not in any stats read before the round.
 */
async function ruleOutReviewers(
  manager: EntityManager,
  runId: number,
  steps: readonly string[],
): Promise<{ id: number; step: string }[]> {
  if (steps.length === 0) return [];
  const [rows] = await manager.query<[{ id: number; step: string }[], number]>(
    `UPDATE step_stats SET status = 'done' WHERE id IN (
       SELECT DISTINCT ON (step) id FROM step_stats
       WHERE run_id = $1 AND step = ANY($2::text[]) AND finished_at IS NOT NULL ORDER BY step, id DESC
     ) AND status <> 'done' RETURNING id, step`,
    [runId, steps],
  );
  return rows;
}

/** The newest finished visit of each step and the unfinished rows of a run, in one read by the run index. */
async function readRows(manager: EntityManager, runId: number): Promise<StepRow[]> {
  return manager.query(
    `(SELECT DISTINCT ON (step) step, status, TRUE AS finished, finished_at AS "finishedAt" FROM step_stats
      WHERE run_id = $1 AND finished_at IS NOT NULL ORDER BY step, id DESC)
     UNION ALL
     (SELECT step, status, FALSE AS finished, NULL AS "finishedAt" FROM step_stats
      WHERE run_id = $1 AND finished_at IS NULL)`,
    [runId],
  );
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

/**
 * The left or passed steps with a finished visit that the run's latest rebase marked to run again and that have not run
 * since. Whichever way the run moved, the run page reads them again, so their row says it, not done. The rebase row is
 * read only when such a step exists.
 */
async function awaitingRebase(
  manager: EntityManager,
  runId: number,
  rows: readonly StepRow[],
  steps: readonly string[],
): Promise<string[]> {
  const visits = new Map<string, { finishedAt: string }>();
  for (const row of rows) {
    if (row.finished && steps.includes(row.step) && row.finishedAt)
      visits.set(row.step, { finishedAt: row.finishedAt });
  }
  return visits.size === 0 ? [] : stepsAwaitingRebase(manager, runId, visits);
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
  if (leftVisits(rows, after.currentStep).includes(storedVisit.step)) {
    const earned = storedVisit.step !== 'code-review' || (await hasReviewVerdict(manager, after.id));
    words.set(storedVisit.step, earned ? 'done' : 'skipped');
  }
  return applySettled(manager, after.id, words, []);
}

/** Reads once, when first asked. */
function once<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => (pending ??= read());
}

/**
 * Code review is never written done without a stored verdict: a passed code review reads skipped, and a code review the
 * run has not reached keeps the row it has. The verdict is read only when code review is about to read done.
 */
async function withoutUnearnedDone(
  words: Map<string, string>,
  after: StatusFacts,
  verdict: () => Promise<boolean>,
): Promise<void> {
  if (words.get('code-review') !== 'done' || (await verdict())) return;
  // A run that is done at code review has passed it.
  const passed =
    isPassed('code-review', after.currentStep) || (after.status === 'done' && after.currentStep === 'code-review');
  if (passed) words.set('code-review', 'skipped');
  else words.delete('code-review');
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
  const verdict = once(() => hasReviewVerdict(manager, after.id));
  const back = movedBack(before, after) ? aheadRows(rows, after.currentStep) : [];
  // A code review with no verdict keeps the row it has when the run moves back before it.
  const ahead =
    back.includes('code-review') && !(await verdict()) ? back.filter((step) => step !== 'code-review') : back;
  for (const step of ahead) words.delete(step);
  const removed = [...settled.removed.filter((step) => !ahead.includes(step)), ...ahead];
  if (after.status === 'done') removed.push(...againOf(rows));
  const newest = newestOf(rows);
  const overtaken = passedSteps(before, after).filter((step) => !isKeptWord(newest.get(step) ?? ''));
  const lefts = leftVisits(rows, after.currentStep);
  const again = await awaitingRebase(manager, after.id, rows, [...overtaken, ...lefts]);
  for (const step of [...overtaken, ...lefts]) words.set(step, again.includes(step) ? 'again' : 'done');
  const current = heldWord(after, isHeld(manager, after.key)) ?? currentWord(after, storedVisit);
  if (current !== null) words.set(after.currentStep, current);
  await withoutUnearnedDone(words, after, verdict);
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

  /** The newest row of each step of a run: one status read by the run index, whatever the number of steps. */
  async latest(runId: number): Promise<Map<string, LatestRow>> {
    return (await latestRows(this.data.manager, [runId])).get(runId) ?? new Map<string, LatestRow>();
  }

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

  /** The planner ruled these reviewers' findings out: their newest visits read done, and a page that holds a visit reads it again. */
  async ruledOut(run: Pick<RunEntity, 'id' | 'key'>, steps: readonly string[]): Promise<void> {
    if (steps.length === 0) return;
    const changed = await this.data.transaction((manager) => ruleOutReviewers(manager, run.id, steps));
    tellStatuses(
      this.live,
      run.key,
      changed.map(({ step }) => step),
    );
    for (const { id, step } of changed) this.live?.changed({ kind: 'visit', key: run.key, step, id });
  }

  private async setReviewRow(run: Pick<RunEntity, 'id' | 'key'>, step: string, status: string): Promise<void> {
    const row = reviewRowOf(step);
    if (row === null) return;
    const changed = await setOpenStatus(this.data.manager, run.id, row, status);
    tellStatuses(this.live, run.key, changed ? [row] : []);
  }
}
