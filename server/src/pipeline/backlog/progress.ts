import { milestoneWorkDone } from '../../contract/steps/milestone-work';
import { settled } from '../../contract/steps/subtask';
import type { BacklogTaskRecord } from '../../history/backlog/backlog.repository';
import type { MilestoneStatus, RequirementStatus } from '../../contract/backlog/backlog';

interface RequirementFacts {
  ref: string;
  milestoneId: number;
  status: RequirementStatus;
}

interface MilestoneFacts {
  id?: number;
  number: number;
  status: MilestoneStatus;
}

/** What the tasks' merges bring: the requirements that become ready (and so close) and the active milestones whose work is done. */
interface Progress {
  requirements: string[];
  milestones: number[];
}

/**
 * A requirement is ready when at least one task covers it, every covering task is merged or skipped, and at least one is merged;
 * one that no task covers never is. A milestone is ready when it is active and its work is done (`milestoneWorkDone`) once these writes count:
 * every task of it merged or skipped and every requirement of it closed; one with no tasks and no requirements never is.
 * And every repository a merged task of the milestone names passes (`passes`: green or no CI); a skipped task is not looked at.
 */
export function backlogProgress(
  requirements: RequirementFacts[],
  milestones: MilestoneFacts[],
  tasks: Pick<BacklogTaskRecord, 'covers' | 'status' | 'milestoneId' | 'repositories'>[],
  passes: (repository: string) => boolean,
): Progress {
  const ready = requirements.filter((requirement) => {
    if (requirement.status === 'closed') return false;
    const covering = tasks.filter((task) => task.covers.includes(requirement.ref));
    const finished = covering.every(settled);
    return covering.length > 0 && finished && covering.some((task) => task.status === 'merged');
  });
  const closing = new Set(ready.map((requirement) => requirement.ref));
  const done = milestones.filter((milestone) => {
    const own = requirements
      .filter((requirement) => requirement.milestoneId === milestone.id)
      .map((requirement) => (closing.has(requirement.ref) ? { status: 'closed' as const } : requirement));
    const ownTasks = tasks.filter((task) => task.milestoneId === milestone.id);
    const mergedRepositories = ownTasks.filter((task) => task.status === 'merged').flatMap((task) => task.repositories);
    return (
      milestone.status === 'active' &&
      milestoneWorkDone(ownTasks, own) &&
      mergedRepositories.every((repository) => passes(repository))
    );
  });
  return {
    requirements: ready.map(({ ref }) => ref),
    milestones: done.map((milestone) => milestone.number),
  };
}
