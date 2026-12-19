import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import type { MilestoneStatus } from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { RunEntity } from '../runs/run.entity';
import type { TaskStateRow } from '../run-state';
import { MilestoneEntity } from './backlog.entities';
import { isStartedRun, statusOf } from './task-rows';
import { dependencySlugs } from './writers';

/** A milestone as the list shows it. */
export interface MilestoneRow {
  id: number;
  backlogId: number;
  number: number;
  title: string;
  status: MilestoneStatus;
}

/** The columns of a task's run row that the list reads: its state, its place in the flow and its stored estimate, never its prompt. */
export type SummaryRun = TaskStateRow & Pick<RunEntity, 'id' | 'key' | 'ownerSince' | 'agentCalls' | 'eta'>;

/** A task of a milestone as the list reads it; its run is set once the run has started. */
export interface SummaryTask {
  milestoneId: number;
  slug: string;
  status: SubtaskStatus;
  depends: string[];
  run: SummaryRun | null;
}

/** The few aggregate reads behind the backlog list. None reads a task's prompt, a decision, an event or a requirement. */
@Injectable()
export class BacklogSummaryReads {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The milestones of every backlog, or of the one with this id, in backlog and number order. */
  async milestones(backlogId?: number): Promise<MilestoneRow[]> {
    const rows = await this.dataSource.manager.find(MilestoneEntity, {
      select: { id: true, backlogId: true, number: true, title: true, status: true },
      ...(backlogId === undefined ? {} : { where: { backlogId } }),
      order: { backlogId: 'ASC', number: 'ASC' },
    });
    return rows.map((row) => ({ ...row, status: row.status as MilestoneStatus }));
  }

  /** The tasks of these milestones in task order, each with the run row once it has started. */
  async activeTasks(milestoneIds: readonly number[]): Promise<SummaryTask[]> {
    if (milestoneIds.length === 0) return [];
    const manager = this.dataSource.manager;
    const rows = await manager.find(RunEntity, {
      select: {
        id: true,
        key: true,
        taskId: true,
        milestoneId: true,
        status: true,
        taskStatus: true,
        state: true,
        stateReason: true,
        mergeOutcome: true,
        currentStep: true,
        ownerSince: true,
        agentCalls: true,
        eta: true,
        dependsRefs: true,
      },
      where: { milestoneId: In([...milestoneIds]) },
      order: { position: 'ASC', id: 'ASC' },
    });
    const slugs = await dependencySlugs(manager, rows);
    return rows.map((row) => ({
      milestoneId: row.milestoneId as number,
      slug: row.taskId as string,
      status: statusOf(row),
      depends: [...(slugs.get(row.id) ?? []), ...(JSON.parse(row.dependsRefs) as string[])],
      run: isStartedRun(row) ? row : null,
    }));
  }
}
