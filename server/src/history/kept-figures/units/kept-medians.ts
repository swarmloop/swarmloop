import type { EntityManager } from 'typeorm';
import { inOperation } from '../../../core/runtime/operation';
import { KEPT_MEDIANS_OPERATION } from '../../database/query-budget';
import { write } from '../../database/raw-query';
import { CENTS, medianSql, unitValuesSql } from './unit-sql';

/**
 * Works the medians of a task and of an epic merged, over all time, out again from the merged runs and keeps them
 * beside the other totals of 'all': their times, their spend in cents and the tasks inside an epic. It is the one
 * statement that reads every merged run, sent only when a run ends merged or a merge is taken back. A median cannot
 * be added to or subtracted from. `except` is a run that is on its way
 * out, whose subtasks go with it.
 */
export async function refreshKeptMedians(manager: EntityManager, except?: number): Promise<void> {
  await inOperation({ kind: 'status change', name: KEPT_MEDIANS_OPERATION }, () =>
    write(
      manager,
      `WITH ${unitValuesSql({ ranged: false, except: except !== undefined })}
       UPDATE figure_totals SET
         task_median_ms = ${medianSql('task', 'ms', true)}, epic_median_ms = ${medianSql('epic', 'ms', true)},
         task_median_cents = ${medianSql('task', CENTS)}, epic_median_cents = ${medianSql('epic', CENTS)},
         epic_median_tasks = ${medianSql('epic', 'inside')}
       WHERE scope = 'all'`,
      { except: except ?? 0 },
    ),
  );
}
