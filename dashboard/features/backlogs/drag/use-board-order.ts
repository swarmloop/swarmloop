import { useState } from 'react';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { changeBacklogTask, getBacklogTask, moveBacklogMilestone } from '../../../lib/endpoints/backlog-endpoints';
import type { DragTarget } from './use-row-drag';
import { boardGroups, groupMilestone } from './milestone-groups';

/** The id a milestone's drag handle carries; a task's is its slug. */
export const MILESTONE_ID_PREFIX = 'milestone:';
/** The drag groups of the milestones are `milestones:queued` and `milestones:proposed`. */
const MILESTONE_GROUP_PREFIX = 'milestones:';

/**
 * The drops of the board, which every drag ends in: a task goes to a place in a group (`tasks:M<n>` or `tasks:items`),
 * a milestone to a place among those of its status (`milestones:queued` or `milestones:proposed`). A refusal is the
 * server's sentence, shown under the table until the next drop succeeds.
 */
export function useBoardOrder(
  view: BacklogView,
  onItems: (items: BacklogItemsPart) => void,
): { drop: (id: string, target: DragTarget) => void; refusal: string } {
  const [refusal, setRefusal] = useState('');
  const send = (call: Promise<BacklogItemsPart>): void => {
    setRefusal('');
    call.then(onItems, (error: unknown) =>
      setRefusal(error instanceof Error ? error.message : 'The move was refused.'),
    );
  };
  const dropMilestone = (number: number, { group, index }: DragTarget): void => {
    const status = group.slice(MILESTONE_GROUP_PREFIX.length);
    const inStatus = boardGroups(view).flatMap((item) => (item.milestone?.status === status ? item.milestone : []));
    if (!inStatus.some((item) => item.number === number)) {
      return;
    }
    const rest = inStatus.filter((item) => item.number !== number);
    send(moveBacklogMilestone(view.name, number, rest[index - 1]?.number ?? null));
  };
  // A task outside the milestone the page shows is not in the view: its revision comes from the task's own read.
  const revisionOf = async (slug: string): Promise<number> =>
    view.tasks.find((item) => item.slug === slug)?.revision ?? (await getBacklogTask(view.name, slug)).revision;
  const dropTask = (slug: string, { group, index }: DragTarget): void => {
    send(
      revisionOf(slug).then((expectedRevision) =>
        changeBacklogTask(view.name, slug, { position: index, milestone: groupMilestone(group), expectedRevision }),
      ),
    );
  };
  const drop = (id: string, target: DragTarget): void => {
    const ofMilestone = target.group.startsWith(MILESTONE_GROUP_PREFIX);
    if (id.startsWith(MILESTONE_ID_PREFIX) !== ofMilestone) {
      return;
    }
    if (ofMilestone) {
      dropMilestone(Number(id.slice(MILESTONE_ID_PREFIX.length)), target);
    } else {
      dropTask(id, target);
    }
  };
  return { drop, refusal };
}
