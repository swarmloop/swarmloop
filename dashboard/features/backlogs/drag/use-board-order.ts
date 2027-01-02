import { useState } from 'react';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { changeBacklogTask, getBacklogTask } from '../../../lib/endpoints/backlog-endpoints';
import type { DragTarget } from './use-row-drag';
import { groupMilestone } from './milestone-groups';

/**
 * The drops of the board, which every drag ends in: a task goes to a place in a group (`tasks:M<n>` or `tasks:items`).
 * A refusal is the server's sentence, shown under the table until the next drop succeeds.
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
  // A task outside the milestone the page shows is not in the view: its revision comes from the task's own read.
  const revisionOf = async (slug: string): Promise<number> =>
    view.tasks.find((item) => item.slug === slug)?.revision ?? (await getBacklogTask(view.name, slug)).revision;
  const drop = (slug: string, { group, index }: DragTarget): void => {
    send(
      revisionOf(slug).then((expectedRevision) =>
        changeBacklogTask(view.name, slug, { position: index, milestone: groupMilestone(group), expectedRevision }),
      ),
    );
  };
  return { drop, refusal };
}
