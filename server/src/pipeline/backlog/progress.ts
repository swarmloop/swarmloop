import { milestoneWorkDone } from '../../contract/steps/milestone-work';
import type { BacklogTaskRecord } from '../../history/backlog/backlog.repository';
import type { MilestoneStatus } from '../../contract/backlog/backlog';

interface MilestoneFacts {
  id?: number;
  number: number;
  status: MilestoneStatus;
  /** Names the last time a task joined the milestone. */
  workMark?: string | null;
}

/** A milestone whose work is done: its number, and the mark of the work that is done. */
interface ReadyMilestone {
  number: number;
  workMark: string;
}

/**
 * A milestone is ready when it is active and its work is done (`milestoneWorkDone`): it has a task and every task of it is merged or skipped.
 * Each comes with the mark of its work, so work that becomes done again is a new one.
 * And every repository a merged task of the milestone names passes (`passes`: green or no CI); a skipped task is not looked at.
 */
export function backlogProgress(
  milestones: MilestoneFacts[],
  tasks: Pick<BacklogTaskRecord, 'status' | 'milestoneId' | 'repositories'>[],
  passes: (repository: string) => boolean,
): ReadyMilestone[] {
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
    .map((milestone) => ({ number: milestone.number, workMark: milestone.workMark ?? '' }));
}
