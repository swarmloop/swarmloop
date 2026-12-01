import type { EntityManager } from 'typeorm';
import type { SubtaskStatus } from '../../contract/states/run-state';
import { RunEntity } from '../entities';
import { BacklogEntity, MilestoneEntity } from './backlog.entities';
import { statusOf } from './task-rows';

/** The active milestone of one backlog with its tasks, as the Overview's Where we are reads them. */
export interface ActiveMilestoneRows {
  backlog: string;
  milestone: { id: number; number: number; title: string };
  tasks: {
    key: string;
    slug: string;
    status: SubtaskStatus;
    depends: string[];
    position: number;
    /** The task's own run, planned or started: Up next finds a planned task by it. */
    runKey: string | null;
  }[];
}

const SEPARATOR = String.fromCharCode(31);

/**
 * The active milestone of each backlog and its tasks, in one statement: the runs that hold a task of an active
 * milestone, with their backlog, their milestone and the slugs of the tasks they depend on. A backlog with no active
 * milestone gives no entry.
 */
export async function activeMilestoneRows(manager: EntityManager): Promise<ActiveMilestoneRows[]> {
  const { entities, raw } = await manager
    .createQueryBuilder(RunEntity, 'run')
    .innerJoin(MilestoneEntity, 'milestone', 'milestone.id = run.milestoneId AND milestone.status = :active', {
      active: 'active',
    })
    .innerJoin(BacklogEntity, 'backlog', 'backlog.id = run.backlogId')
    .addSelect('backlog.name', 'backlogName')
    .addSelect('milestone.number', 'milestoneNumber')
    .addSelect('milestone.title', 'milestoneTitle')
    .addSelect(
      `(SELECT group_concat(depended.task_id, char(31)) FROM run_dependencies link
        JOIN runs depended ON depended.id = link.depends_on_run_id WHERE link.run_id = run.id)`,
      'dependencySlugs',
    )
    .orderBy('run.backlogId')
    .addOrderBy('milestone.number')
    .addOrderBy('run.position')
    .addOrderBy('run.id')
    .getRawAndEntities<{
      backlogName: string;
      milestoneNumber: number;
      milestoneTitle: string;
      dependencySlugs: string | null;
    }>();
  const milestones = new Map<number, ActiveMilestoneRows>();
  entities.forEach((run, index) => {
    const found = raw[index];
    const id = run.milestoneId as number;
    const entry = milestones.get(id) ?? {
      backlog: found.backlogName,
      milestone: { id, number: found.milestoneNumber, title: found.milestoneTitle },
      tasks: [],
    };
    entry.tasks.push({
      key: run.key,
      slug: run.taskId as string,
      status: statusOf(run),
      depends: [
        ...(found.dependencySlugs === null ? [] : found.dependencySlugs.split(SEPARATOR)),
        ...(JSON.parse(run.dependsRefs) as string[]),
      ],
      position: run.position ?? 0,
      runKey: run.key,
    });
    milestones.set(id, entry);
  });
  return [...milestones.values()];
}
