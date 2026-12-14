import type { Repository } from 'typeorm';
import { skippedRunSql } from '../../run-state';
import type { RunEntity } from '../run.entity';

/** The merged or closed epics that still have a subtask to close: one not done, or one done whose workspace is not freed. Newest first. */
export async function listDoneEpicsWithOpenSubtasks(runs: Repository<RunEntity>): Promise<RunEntity[]> {
  return runs
    .createQueryBuilder('epic')
    .where('epic.parent_run_id IS NULL AND epic.epic_at IS NOT NULL AND epic.status = :status', { status: 'done' })
    .andWhere(`NOT ${skippedRunSql('epic')}`)
    .andWhere(
      `EXISTS (SELECT 1 FROM runs child WHERE child.parent_run_id = epic.id AND (child.state IS NULL OR child.state != 'done' OR child.workspace IS NULL))`,
    )
    .orderBy('epic.created_at', 'DESC')
    .addOrderBy('epic.id', 'DESC')
    .getMany();
}
