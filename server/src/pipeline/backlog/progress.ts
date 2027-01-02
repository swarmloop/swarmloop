import { milestoneWorkDone } from '../../contract/steps/milestone-work';
import type { BacklogTaskRecord } from '../../history/backlog/backlog.repository';
import type { MilestoneStatus } from '../../contract/backlog/backlog';

interface MilestoneFacts {
  id?: number;
  number: number;
  status: MilestoneStatus;
}

/**
 * A milestone is ready when it is active and its work is done (`milestoneWorkDone`): it has a task and every task of it is merged or skipped.
 * And every repository a merged task of the milestone names passes (`passes`: green or no CI); a skipped task is not looked at.
 */
export function backlogProgress(
  milestones: MilestoneFacts[],
  tasks: Pick<BacklogTaskRecord, 'status' | 'milestoneId' | 'repositories'>[],
  passes: (repository: string) => boolean,
): number[] {
  return milestones
    .filter((milestone) => {
      const ownTasks = tasks.filter((task) => task.milestoneId === milestone.id);
      const mergedRepositories = ownTasks
        .filter((task) => task.status === 'merged')
        .flatMap((task) => task.repositories);
      return (
        milestone.status === 'active' &&
        milestoneWorkDone(ownTasks) &&
        mergedRepositories.every((repository) => passes(repository))
      );
    })
    .map((milestone) => milestone.number);
}
