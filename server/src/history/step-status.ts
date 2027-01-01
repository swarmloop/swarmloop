import type { DeepPartial, EntityManager, Repository } from 'typeorm';
import { STEPS } from '../contract/steps/steps';
import type { LiveHub } from '../live/live.hub';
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

/**
 * Stores a finished visit: the unfinished row of its step is dropped and the finished row saved in the same transaction
 * the caller holds, so the finished row takes the id the visit ends with.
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
  return stepStats.save(stepStats.create(row));
}

/**
 * Sets the unfinished rows of a run to these words in one multi-row upsert. A step that is named twice keeps its last
 * word, since one statement cannot touch a row twice. Returns the steps whose row changed.
 */
async function upsertOpen(
  manager: EntityManager,
  runId: number,
  words: ReadonlyMap<string, string>,
): Promise<string[]> {
  if (words.size === 0) return [];
  const values: unknown[] = [runId];
  const tuples = [...words].map(([step, status]) => {
    values.push(step, status);
    const at = values.length - 1;
    return `($1::integer, $${at}::text, $${at + 1}::text)`;
  });
  const rows: { step: string }[] = await manager.query(
    `INSERT INTO step_stats (run_id, step, status) VALUES ${tuples.join(', ')}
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
  const gated = LIVE_WORDS.includes(status);
  const values = gated ? [runId, step, status, runStepOf(step)] : [runId, step, status];
  const condition = gated
    ? "WHERE EXISTS (SELECT 1 FROM runs WHERE id = $1 AND status = 'running' AND current_step = $4)"
    : '';
  const rows: unknown[] = await manager.query(
    `INSERT INTO step_stats (run_id, step, status) SELECT $1::integer, $2::text, $3::text ${condition}
     ON CONFLICT (run_id, step) WHERE finished_at IS NULL
     DO UPDATE SET status = EXCLUDED.status WHERE step_stats.status <> EXCLUDED.status
     RETURNING step`,
    values,
  );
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
 * Sets a reviewer's newest row to done, once the planner rules its finding out. The only write to a finished row. Returns
 * the run and step of the row when it changed.
 */
export async function setReviewerDone(
  manager: EntityManager,
  rowId: number,
): Promise<{ runId: number; step: string } | null> {
  // An UPDATE answers with its rows and their count, as the driver gives an UPDATE or a DELETE.
  const [rows] = await manager.query<[{ run_id: number; step: string }[], number]>(
    "UPDATE step_stats SET status = 'done' WHERE id = $1 AND status <> 'done' RETURNING run_id, step",
    [rowId],
  );
  const [row] = rows;
  return row ? { runId: Number(row.run_id), step: row.step } : null;
}

/** The newest status of each step of several runs, by run id, in one query by the run index. */
export async function latestStatuses(
  manager: EntityManager,
  runIds: readonly number[],
): Promise<Map<number, Map<string, string>>> {
  const byRun = new Map(runIds.map((runId) => [runId, new Map<string, string>()]));
  if (runIds.length === 0) return byRun;
  const rows: { run_id: number; step: string; status: string }[] = await manager.query(
    `SELECT DISTINCT ON (run_id, step) run_id, step, status FROM step_stats
     WHERE run_id = ANY($1::integer[]) ORDER BY run_id, step, id DESC`,
    [runIds],
  );
  for (const row of rows) byRun.get(Number(row.run_id))?.set(row.step, row.status);
  return byRun;
}

/** The newest finished visit of each step and the unfinished rows of a run, in one read by the run index. */
async function readRows(manager: EntityManager, runId: number): Promise<StepRow[]> {
  return manager.query(
    `(SELECT DISTINCT ON (step) step, status, TRUE AS finished FROM step_stats
      WHERE run_id = $1 AND finished_at IS NOT NULL ORDER BY step, id DESC)
     UNION ALL
     (SELECT step, status, FALSE AS finished FROM step_stats WHERE run_id = $1 AND finished_at IS NULL)`,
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
  const visits = new Map<string, string>();
  for (const row of rows.filter((item) => item.finished)) visits.set(row.step, row.status);
  const words = new Map<string, string>();
  const removed: string[] = [];
  for (const row of rows) {
    if (row.finished || row.step === except || !LIVE_WORDS.includes(row.status)) continue;
    const visit = visits.get(row.step);
    if (visit !== undefined) words.set(row.step, settledWord(visit));
    else if (row.status === 'running') words.set(row.step, 'failed');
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

/** The steps a run passed over when it moved forward: from the step it left up to the one it moved to, or from the start. */
function passedSteps(before: StatusFacts | null, after: StatusFacts): string[] {
  const from = before === null ? 0 : STEPS.indexOf(before.currentStep as (typeof STEPS)[number]);
  const to = STEPS.indexOf(after.currentStep as (typeof STEPS)[number]);
  return from >= 0 && to > from ? STEPS.slice(from, to) : [];
}

/** The words a left step keeps: a passed word, and again for a step the run will run again. */
const KEPT_WORDS: readonly string[] = [...PASSED_WORDS, 'again'];

/**
 * The run's own steps a move left that read done today: each whose newest row is not kept, whatever the direction of the
 * move. Reviewer rows are left out, since their words belong to the reviewer events.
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
 * Follows a run's write in the transaction that made it: the current step's row takes the run's word, the steps it passed
 * over and that did not pass read done, and the preparing and running rows it left settle. A run that is done removes the
 * rows that read again, since no step of it runs again. A write that changes no status, step or attempt writes nothing.
 * Each step appears once in the upsert, and the current step's word wins over a settled one. Returns the steps whose row
 * changed.
 */
export async function followRun(
  manager: EntityManager,
  before: StatusFacts | null,
  after: RunFacts,
  storedVisit?: Pick<StepStatEntity, 'step' | 'status'>,
): Promise<string[]> {
  if (!movesStatus(before, after)) return [];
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
  if (moved) for (const step of leftVisits(rows, after.currentStep)) words.set(step, 'done');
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
