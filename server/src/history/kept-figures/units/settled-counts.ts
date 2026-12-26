import type { EntityManager } from 'typeorm';
import type { RunEntity } from '../../entities';
import { write } from '../../database/raw-query';

/** Where a backlog task stands as far as the settled counts go: its backlog, its milestone and the status it keeps. */
type SettledPlace = Pick<RunEntity, 'backlogId' | 'milestoneId' | 'taskStatus' | 'parentRunId'>;

/** The totals row and the column that count a task of this place; none for a task that is not settled or has no backlog. */
function countedAs(place: SettledPlace | null): { scope: string; column: 'settled_merged' | 'settled_skipped' } | null {
  if (!place || place.backlogId === null || place.parentRunId !== null) return null;
  if (place.taskStatus !== 'merged' && place.taskStatus !== 'skipped') return null;
  return {
    scope: place.milestoneId === null ? `items:${place.backlogId}` : `milestone:${place.milestoneId}`,
    column: place.taskStatus === 'merged' ? 'settled_merged' : 'settled_skipped',
  };
}

/** A task that was `before` and is `after`; null for a task that did not exist, or is gone. */
interface SettledMove {
  before: SettledPlace | null;
  after: SettledPlace | null;
}

/**
 * The one writer of the settled counts: each task that was `before` and is `after` (null for a task that did not exist, or
 * is gone) takes one off the count of its old place and puts one on the count of its new place, all in one statement and in
 * the caller's transaction, so a merge, a skip, a reopen, a move to another milestone and a deletion all keep the count
 * right. A task that stays in the same place sends nothing.
 */
export async function moveSettledCounts(manager: EntityManager, moves: readonly SettledMove[]): Promise<void> {
  const deltas = new Map<string, { settled_merged: number; settled_skipped: number }>();
  const add = (place: SettledPlace | null, step: number): void => {
    const counted = countedAs(place);
    if (!counted) return;
    const row = deltas.get(counted.scope) ?? { settled_merged: 0, settled_skipped: 0 };
    row[counted.column] += step;
    deltas.set(counted.scope, row);
  };
  for (const { before, after } of moves) {
    add(before, -1);
    add(after, 1);
  }
  const moved = [...deltas].filter(([, row]) => row.settled_merged !== 0 || row.settled_skipped !== 0);
  if (moved.length === 0) return;
  await write(
    manager,
    `INSERT INTO figure_totals (scope, settled_merged, settled_skipped)
     VALUES ${moved.map((_, index) => `(:scope${index}, :merged${index}, :skipped${index})`).join(', ')}
     ON CONFLICT (scope) DO UPDATE SET settled_merged = figure_totals.settled_merged + excluded.settled_merged,
       settled_skipped = figure_totals.settled_skipped + excluded.settled_skipped`,
    Object.fromEntries<string | number>(
      moved.flatMap(([scope, row], index): [string, string | number][] => [
        [`scope${index}`, scope],
        [`merged${index}`, row.settled_merged],
        [`skipped${index}`, row.settled_skipped],
      ]),
    ),
  );
}

/** One task's move of the settled counts: `moveSettledCounts` with one move. */
export function moveSettledCount(
  manager: EntityManager,
  before: SettledPlace | null,
  after: SettledPlace | null,
): Promise<void> {
  return moveSettledCounts(manager, [{ before, after }]);
}

/**
 * Works the settled counts out of the tasks that are stored, for every milestone and every backlog's tasks of no
 * milestone, in one set-based statement. A migration runs it once for the tasks that exist, and so does a seed that
 * writes task rows set-based; the writers move the counts from there.
 */
export async function refreshSettledCounts(manager: EntityManager): Promise<void> {
  await write(
    manager,
    `INSERT INTO figure_totals (scope, settled_merged, settled_skipped)
     SELECT CASE WHEN run.milestone_id IS NULL THEN 'items:' || run.backlog_id ELSE 'milestone:' || run.milestone_id END,
       COUNT(*) FILTER (WHERE run.task_status = 'merged'), COUNT(*) FILTER (WHERE run.task_status = 'skipped')
     FROM runs run WHERE run.backlog_id IS NOT NULL AND run.parent_run_id IS NULL AND run.task_status IN ('merged', 'skipped')
     GROUP BY 1
     ON CONFLICT (scope) DO UPDATE SET settled_merged = excluded.settled_merged, settled_skipped = excluded.settled_skipped`,
    {},
  );
}
