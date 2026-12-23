import type { EntityManager } from 'typeorm';
import { readOutcome, skippedRunSql } from '../run-state';
import { rows } from '../database/raw-query';
import { RunEntity } from '../entities';
import {
  addToQuarter,
  addToTotals,
  NO_SPLIT,
  quarterOf,
  runScope,
  type QUARTER_NUMBERS,
  type TOTAL_NUMBERS,
} from './figure-writes';

/** The columns of a run row that decide what its outcome adds to the kept figures. */
export type OutcomeColumns = Pick<
  RunEntity,
  'status' | 'state' | 'mergeOutcome' | 'doneAt' | 'endedAt' | 'requirementsMet' | 'requirementsTotal'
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
] as const satisfies readonly (keyof OutcomeColumns)[];

type QuarterNumbers = Partial<Record<(typeof QUARTER_NUMBERS)[number], number>>;
type TotalNumbers = Partial<Record<(typeof TOTAL_NUMBERS)[number], number>>;

/** A run row with the columns its outcome figures are worked out from. */
type OutcomeRow = OutcomeColumns &
  Pick<RunEntity, 'key' | 'updatedAt' | 'parentRunId' | 'spentUsd' | 'subtasksUsd' | 'returns' | 'subtasksReturns'>;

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

async function familyOf(manager: EntityManager, runId: number): Promise<Family> {
  const [family] = await rows<Family>(
    manager,
    `SELECT CAST(COUNT(*) AS integer) AS children,
       CAST(COALESCE(SUM(CASE WHEN ${skippedRunSql('child')} THEN 0 ELSE 1 END), 0) AS integer) AS tasks
     FROM runs child WHERE child.parent_run_id = :runId`,
    { runId },
  );
  return family;
}

/**
 * Adds what the outcome of a run now counts, less what the outcome it had counted (`before`: the outcome columns that
 * moved, as they were), to the quarter rows and the totals of its scopes, in the caller's transaction, after the write
 * of the outcome. An outcome that did not move adds nothing; one that is left, as a failed run that resumes, takes back
 * what it counted. The rules are those of the fill of the kept figures.
 */
export async function addOutcomeChange(
  manager: EntityManager,
  runId: number,
  before: Partial<OutcomeColumns>,
): Promise<void> {
  const now = await manager.getRepository(RunEntity).findOneBy({ id: runId });
  // A column a loaded copy did not read is undefined on it, and says nothing of the row.
  const known = Object.fromEntries(
    OUTCOME_COLUMNS.flatMap((column) => (before[column] === undefined ? [] : [[column, before[column]]])),
  );
  if (!now || Object.entries(known).every(([column, value]) => value === now[column as keyof OutcomeColumns])) return;
  const old: OutcomeRow = { ...now, ...known };
  // A move between states that neither count adds nothing: the family and the scope are not read for it.
  if (!isEnded(now) && !isEnded(old)) return;
  const family = await familyOf(manager, runId);
  const scope = await runScope(manager, runId);
  const split = { ...NO_SPLIT, backlogId: scope.backlogId, milestoneId: scope.milestoneId };
  const added = quarterFiguresOf(now);
  const taken = quarterFiguresOf(old);
  for (const at of new Set([...added.keys(), ...taken.keys()])) {
    const diff = difference(added.get(at) ?? {}, taken.get(at) ?? {});
    if (differs(diff)) await addToQuarter(manager, at, split, diff);
  }
  const totals = difference(totalFiguresOf(now, family), totalFiguresOf(old, family));
  if (!differs(totals)) return;
  const priciestEpic = isMergedEpic(now, family) ? { key: now.key, usd: now.spentUsd + now.subtasksUsd } : undefined;
  await addToTotals(manager, scope.scopes, { ...totals, priciestEpic });
}

/**
 * The outcome columns of the run as they are before a write of its status, with its row locked until the end of the
 * transaction. The caller gives them to `addOutcomeChange` once the write has changed the row.
 */
export function lockOutcome(manager: EntityManager, runId: number): Promise<OutcomeColumns | null> {
  return manager
    .getRepository(RunEntity)
    .findOne({ where: { id: runId }, select: [...OUTCOME_COLUMNS], lock: { mode: 'pessimistic_write' } });
}
