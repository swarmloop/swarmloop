import type { EntityManager } from 'typeorm';
import { inOperation } from '../../../core/runtime/operation';
import { KEPT_MEDIANS_OPERATION } from '../../database/query-budget';
import { write } from '../../database/raw-query';
import { shapeSql, unitValuesSql } from './unit-sql';

/** The columns this keeps in the totals row of a milestone: the sums of its units, then the shape of its runs. */
const SUMMED = ['epic_micro', 'epic_ms', 'epic_timed', 'subtask_count', 'subtask_micro', 'subtask_ms', 'subtask_timed'];
const SHAPED = ['shape_epics', 'shape_subtasks'];
const KEPT = [...SUMMED, ...SHAPED];
const SHAPE_FROM = ['epics', 'subtasks'];

/**
 * Works out again what the units merged of these milestones come to, and the shape of their runs, and keeps it in the
 * totals row of each milestone, so a page read takes it and no read goes over a milestone's runs. It is part of the
 * kept medians' statement: sent only when a run ends merged, a merge is taken back or a done time moves, and it reads
 * the runs of the milestones named, found by their index. `except` is a run on its way out, whose subtasks go with it.
 */
export async function refreshKeptMilestones(
  manager: EntityManager,
  milestoneIds: readonly number[],
  except?: number,
): Promise<void> {
  if (milestoneIds.length === 0) return;
  await inOperation({ kind: 'status change', name: KEPT_MEDIANS_OPERATION }, () =>
    write(
      manager,
      `WITH ${unitValuesSql({ ranged: false, except: except !== undefined, scoped: true })},
       sums AS (
         SELECT milestone_id, SUM(FLOOR(usd * 1000000 + 0.5)) FILTER (WHERE kind = 'epic') AS epic_micro,
           SUM(CASE WHEN ms > 0 THEN ms ELSE 0 END) FILTER (WHERE kind = 'epic') AS epic_ms,
           COUNT(*) FILTER (WHERE kind = 'epic' AND ms > 0) AS epic_timed,
           COUNT(*) FILTER (WHERE of_epic) AS subtask_count,
           SUM(FLOOR(usd * 1000000 + 0.5)) FILTER (WHERE of_epic) AS subtask_micro,
           SUM(CASE WHEN ms > 0 THEN ms ELSE 0 END) FILTER (WHERE of_epic) AS subtask_ms,
           COUNT(*) FILTER (WHERE of_epic AND ms > 0) AS subtask_timed
         FROM unit_values WHERE milestone_id IS NOT NULL GROUP BY milestone_id
       ), shapes AS (${shapeSql('scopeMilestones')})
       INSERT INTO figure_totals (scope, ${KEPT.join(', ')})
       SELECT 'milestone:' || wanted.id, ${SUMMED.map((column) => `COALESCE(sums.${column}, 0)`).join(', ')}, ${SHAPE_FROM.map((column) => `COALESCE(shapes.${column}, 0)`).join(', ')}
       FROM unnest(ARRAY[:...scopeMilestones]::integer[]) AS wanted(id)
         LEFT JOIN sums ON sums.milestone_id = wanted.id LEFT JOIN shapes ON shapes.milestone_id = wanted.id
       ON CONFLICT (scope) DO UPDATE SET ${KEPT.map((column) => `${column} = excluded.${column}`).join(', ')}`,
      { except: except ?? 0, scopeMilestones: [...milestoneIds] },
    ),
  );
}
