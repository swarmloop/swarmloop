import type { EntityManager } from 'typeorm';
import { mergedRunSql, readOutcome, skippedRunSql } from '../run-state';
import { rows, write } from '../database/raw-query';
import { RunEntity } from '../entities';
import { addPendingRun } from '../checks-figures/pending-runs';
import { refreshKeptMedians } from './units/kept-medians';
import { refreshKeptMilestones } from './units/kept-milestones';
import {
  addToQuarter,
  addToTotals,
  NO_SPLIT,
  quarterOf,
  scopeOfRow,
  type QUARTER_NUMBERS,
  type TOTAL_NUMBERS,
} from './figure-writes';

/** The columns of a run row that decide what its outcome adds to the kept figures, and what its units are worth. */
export type OutcomeColumns = Pick<
  RunEntity,
  | 'status'
  | 'state'
  | 'mergeOutcome'
  | 'doneAt'
  | 'endedAt'
  | 'requirementsMet'
  | 'requirementsTotal'
  | 'spentUsd'
  | 'activeMs'
>;

/** The names of the `OutcomeColumns`. */
export const OUTCOME_COLUMNS = [
  'status',
  'state',
  'mergeOutcome',
  'doneAt',
  'endedAt',
  'requirementsMet',
  'requirementsTotal',
  'spentUsd',
  'activeMs',
] as const satisfies readonly (keyof OutcomeColumns)[];

type QuarterNumbers = Partial<Record<(typeof QUARTER_NUMBERS)[number], number>>;
type TotalNumbers = Partial<Record<(typeof TOTAL_NUMBERS)[number], number>>;

/** A run row with the columns its outcome figures are worked out from. */
type OutcomeRow = OutcomeColumns &
  Pick<
    RunEntity,
    | 'id'
    | 'key'
    | 'updatedAt'
    | 'parentRunId'
    | 'backlogId'
    | 'milestoneId'
    | 'subtasksUsd'
    | 'returns'
    | 'subtasksReturns'
  >;

/** A run's subtasks, and those of them that were not skipped. */
interface Family {
  children: number;
  tasks: number;
}

const isMerged = (row: OutcomeColumns): boolean =>
  row.state === 'done' && 'merged' in (readOutcome(row.mergeOutcome) ?? {});

/** Whether the run is in an outcome that adds to the figures: done or failed. */
const isEnded = (row: OutcomeColumns): boolean =>
  row.state === 'done' || row.status === 'done' || row.status === 'failed';

const isClosed = (row: OutcomeColumns): boolean =>
  row.state === 'done' && !isMerged(row) && 'closed' in (readOutcome(row.mergeOutcome) ?? {});

const returnsOf = (row: OutcomeRow): number => row.returns + row.subtasksReturns;

/**
 * Whether the change of the outcome from `old` to `now` moves what the kept medians are made of: a run that is merged now
 * or was before, or the done time, spend or active time of a run that was merged and still is. A run that reaches done
 * before its merge is not counted yet.
 */
const movesMedians = (now: OutcomeRow, old: OutcomeRow): boolean =>
  isMerged(now) !== isMerged(old) ||
  (isMerged(now) && (now.doneAt !== old.doneAt || now.spentUsd !== old.spentUsd || now.activeMs !== old.activeMs));

/** Works the units of the milestone the run counts in out again; `except` is the run on its way out. */
async function refreshMilestoneOf(manager: EntityManager, row: OutcomeRow, except?: number): Promise<void> {
  const { milestoneId } = await scopeOfRow(manager, row);
  if (milestoneId !== null) await refreshKeptMilestones(manager, [milestoneId], except);
}

/** What the run adds to the quarter rows, by the quarter it counts in: only a top-level run is counted there. */
function quarterFiguresOf(row: OutcomeRow): Map<string, QuarterNumbers> {
  const figures = new Map<string, QuarterNumbers>();
  if (row.parentRunId !== null) return figures;
  const merged = isMerged(row);
  if (merged && row.doneAt) {
    figures.set(quarterOf(row.doneAt), {
      merged: 1,
      requirementsMet: row.requirementsMet ?? 0,
      requirementsTotal: row.requirementsTotal ?? 0,
    });
  }
  const ending = quarterOf(row.endedAt ?? row.doneAt ?? row.updatedAt);
  figures.set(ending, {
    ...figures.get(ending),
    closed: isClosed(row) ? 1 : 0,
    failed: row.status === 'failed' ? 1 : 0,
    firstTry: row.status === 'done' && returnsOf(row) === 0 ? 1 : 0,
    caughtAndFixed: merged ? returnsOf(row) : 0,
  });
  return figures;
}

/** Whether the run is a merged top-level run with subtasks: an epic. */
const isMergedEpic = (row: OutcomeRow, family: Family): boolean =>
  isMerged(row) && row.parentRunId === null && family.children > 0;

/** What the run adds to the totals of its scopes. */
function totalFiguresOf(row: OutcomeRow, family: Family): TotalNumbers {
  const topLevel = row.parentRunId === null;
  const merged = isMerged(row);
  const task = merged && (!topLevel || family.children === 0);
  const epic = isMergedEpic(row, family);
  return {
    ...(task ? { merged: 1, mergedTaskUsd: row.spentUsd, firstTry: row.returns === 0 ? 1 : 0 } : {}),
    ...(epic
      ? {
          epicsMerged: 1,
          epicUsd: row.spentUsd + row.subtasksUsd,
          epicTasks: family.tasks,
          epicReturns: returnsOf(row),
        }
      : {}),
    ...(merged && topLevel
      ? { requirementsMet: row.requirementsMet ?? 0, requirementsTotal: row.requirementsTotal ?? 0 }
      : {}),
    ...(topLevel && row.status === 'failed' ? { failed: 1 } : {}),
  };
}

/** What `added` has more than `taken`, by key, without the keys that do not differ. */
function difference<Key extends string>(
  added: Partial<Record<Key, number>>,
  taken: Partial<Record<Key, number>>,
): Partial<Record<Key, number>> {
  const diff: Partial<Record<Key, number>> = {};
  for (const key of new Set([...Object.keys(added), ...Object.keys(taken)]) as Set<Key>) {
    const delta = (added[key] ?? 0) - (taken[key] ?? 0);
    if (delta !== 0) diff[key] = delta;
  }
  return diff;
}

const differs = (figures: object): boolean => Object.keys(figures).length > 0;

/** The subtasks of a run, less `except`: a subtask that is on its way out. */
async function familyOf(manager: EntityManager, runId: number, except = 0): Promise<Family> {
  const [family] = await rows<Family>(
    manager,
    `SELECT CAST(COUNT(*) AS integer) AS children,
       CAST(COALESCE(SUM(CASE WHEN ${skippedRunSql('child')} THEN 0 ELSE 1 END), 0) AS integer) AS tasks
     FROM runs child WHERE child.parent_run_id = :runId AND child.id <> :except`,
    { runId, except },
  );
  return family;
}

/** A run row with its family: what the outcome figures are worked out from. */
interface Counted {
  row: OutcomeRow;
  family: Family;
}

/**
 * Adds what `now` counts, less what `old` counted (null: nothing), to the quarter rows and the totals of the scopes of
 * the run `of`, in the caller's transaction. The scope is read only when a figure differs.
 */
async function addOutcomeDifference(
  manager: EntityManager,
  of: OutcomeRow,
  now: Counted | null,
  old: Counted | null,
): Promise<void> {
  const added = now ? quarterFiguresOf(now.row) : new Map<string, QuarterNumbers>();
  const taken = old ? quarterFiguresOf(old.row) : new Map<string, QuarterNumbers>();
  const quarters = [...new Set([...added.keys(), ...taken.keys()])]
    .map((at): [string, QuarterNumbers] => [at, difference(added.get(at) ?? {}, taken.get(at) ?? {})])
    .filter(([, diff]) => differs(diff));
  const totals = difference(
    now ? totalFiguresOf(now.row, now.family) : {},
    old ? totalFiguresOf(old.row, old.family) : {},
  );
  if (quarters.length === 0 && !differs(totals)) return;
  const scope = await scopeOfRow(manager, of);
  const split = { ...NO_SPLIT, backlogId: scope.backlogId, milestoneId: scope.milestoneId };
  for (const [at, diff] of quarters) await addToQuarter(manager, at, split, diff);
  if (!differs(totals)) return;
  const priciestEpic =
    now && isMergedEpic(now.row, now.family)
      ? { key: now.row.key, usd: now.row.spentUsd + now.row.subtasksUsd }
      : undefined;
  await addToTotals(manager, scope.scopes, { ...totals, priciestEpic });
}

/**
 * Adds what the outcome of a run now counts, less what the outcome it had counted (`before`: the outcome columns that
 * moved, as they were), to the quarter rows and the totals of its scopes, in the caller's transaction, after the write
 * of the outcome. An outcome that did not move adds nothing; one that is left, as a failed run that resumes, takes back
 * what it counted. The rules are those of the fill of the kept figures. `held` is the row after the write, when the
 * caller has it; without it the run is read by id.
 */
export async function addOutcomeChange(
  manager: EntityManager,
  runId: number,
  before: Partial<OutcomeColumns>,
  held?: RunEntity,
): Promise<void> {
  const now = held ?? (await manager.getRepository(RunEntity).findOneBy({ id: runId }));
  // A column a loaded copy did not read is undefined on it, and says nothing of the row.
  const known = Object.fromEntries(
    OUTCOME_COLUMNS.flatMap((column) => (before[column] === undefined ? [] : [[column, before[column]]])),
  );
  if (!now || Object.entries(known).every(([column, value]) => value === now[column as keyof OutcomeColumns])) return;
  // The one write that sets `done_at` also puts the run on the list the checks report pass has not looked at.
  if (known.doneAt === null && now.doneAt !== null) await addPendingRun(manager, runId, now.updatedAt);
  const old: OutcomeRow = { ...now, ...known };
  // A move between states that neither count adds nothing: the family and the scope are not read for it.
  if (!isEnded(now) && !isEnded(old)) return;
  const family = await familyOf(manager, runId);
  await addOutcomeDifference(manager, now, { row: now, family }, { row: old, family });
  if (!movesMedians(now, old)) return;
  await refreshKeptMedians(manager);
  await refreshMilestoneOf(manager, now);
}

/** Takes back what the outcome of a run counted, before its rows go. A run that is not done or failed counted nothing. */
export async function takeBackOutcome(manager: EntityManager, runId: number): Promise<void> {
  const row = await manager.getRepository(RunEntity).findOneBy({ id: runId });
  if (!row || !isEnded(row)) return;
  await addOutcomeDifference(manager, row, null, { row, family: await familyOf(manager, runId) });
  if (!isMerged(row)) return;
  await refreshKeptMedians(manager, runId);
  await refreshMilestoneOf(manager, row, runId);
}

/**
 * Takes a subtask off the outcome its parent counted, when the parent is done or failed: its cost, returns and place in
 * the family go. Called before the subtask's figures leave the parent's columns, which are what the outcome read.
 */
export async function takeBackChildOutcome(
  manager: EntityManager,
  child: Pick<RunEntity, 'id' | 'parentRunId' | 'spentUsd' | 'returns'>,
): Promise<void> {
  const parent =
    child.parentRunId === null ? null : await manager.getRepository(RunEntity).findOneBy({ id: child.parentRunId });
  if (!parent || !isEnded(parent)) return;
  const without: OutcomeRow = {
    ...parent,
    subtasksUsd: parent.subtasksUsd - child.spentUsd,
    subtasksReturns: parent.subtasksReturns - child.returns,
  };
  await addOutcomeDifference(
    manager,
    parent,
    { row: without, family: await familyOf(manager, parent.id, child.id) },
    { row: parent, family: await familyOf(manager, parent.id) },
  );
}

/** The SQL condition, over a top-level run `r`, of the runs a scope's figures hold. */
function scopeCondition(scope: string): string {
  const kind = scope.split(':')[0];
  if (kind === 'backlog') return 'r.backlog_id = :id';
  if (kind === 'milestone') return 'r.milestone_id = :id';
  if (kind === 'items') return 'r.backlog_id = :id AND r.milestone_id IS NULL';
  return 'TRUE';
}

/**
 * Works the priciest epic out again for each scope that holds the removed run or its parent as it, from the epics
 * merged that are left, since a maximum cannot be taken back by subtracting. Called once the run's figures left its parent.
 */
export async function refreshPriciestEpics(manager: EntityManager, removedRunId: number): Promise<void> {
  const held = await rows<{ scope: string }>(
    manager,
    `SELECT scope FROM figure_totals WHERE priciest_epic_key IN (
       SELECT key FROM runs WHERE id = :removedRunId OR id = (SELECT parent_run_id FROM runs WHERE id = :removedRunId))`,
    { removedRunId },
  );
  for (const { scope } of held) {
    const [best] = await rows<{ key: string; usd: number }>(
      manager,
      `SELECT r.key AS key, r.spent_usd + r.subtasks_usd AS usd FROM runs r
       WHERE r.parent_run_id IS NULL AND r.id <> :removedRunId AND ${mergedRunSql('r')} AND ${scopeCondition(scope)}
         AND EXISTS (SELECT 1 FROM runs child WHERE child.parent_run_id = r.id AND child.id <> :removedRunId)
       ORDER BY usd DESC, r.id LIMIT 1`,
      { removedRunId, id: Number(scope.split(':')[1] ?? 0) },
    );
    await write(
      manager,
      'UPDATE figure_totals SET priciest_epic_key = :key, priciest_epic_usd = :usd WHERE scope = :scope',
      { key: best?.key ?? null, usd: best?.usd ?? 0, scope },
    );
  }
}

/**
 * The outcome columns of the run as they are before a write of its status, and the current step and active attempt a
 * step's status follows, with its row locked until the end of the transaction. The caller gives the outcome columns to
 * `addOutcomeChange` once the write has changed the row.
 */
export function lockOutcome(
  manager: EntityManager,
  runId: number,
): Promise<(OutcomeColumns & Pick<RunEntity, 'currentStep' | 'activeAttempt'>) | null> {
  return manager.getRepository(RunEntity).findOne({
    where: { id: runId },
    select: [...OUTCOME_COLUMNS, 'currentStep', 'activeAttempt'],
    lock: { mode: 'pessimistic_write' },
  });
}
