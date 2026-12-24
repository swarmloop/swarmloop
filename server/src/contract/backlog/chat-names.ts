import type { BacklogEventView, BacklogTaskName } from './backlog';
import type { BacklogMessageView } from './chat';

/** The tasks a chat names: by slug, and by the milestone number whose tasks it offers or proposes. */
export interface ChatNamed {
  slugs: string[];
  milestones: number[];
}

/**
 * What the events and messages of a chat name: the `task` fact and the comma list of the `tasks` fact of an event, the
 * tasks and milestones a message offers, and the milestone it proposes. The chat carries the names of exactly these tasks.
 */
export function chatNamed(events: readonly BacklogEventView[], messages: readonly BacklogMessageView[]): ChatNamed {
  const offers = messages.flatMap((message) => message.offers);
  return {
    slugs: [
      ...events.flatMap(({ facts }) => [
        ...(facts.task ? [facts.task] : []),
        ...(facts.tasks ?? '').split(', ').filter((slug) => slug !== ''),
      ]),
      ...offers.flatMap((offer) => ('task' in offer ? [offer.task] : [])),
    ],
    milestones: [
      ...offers.flatMap((offer) => ('milestone' in offer ? [offer.milestone] : [])),
      ...messages.flatMap((message) => (message.proposes === null ? [] : [message.proposes])),
    ],
  };
}

/** True for a task the chat names, by its slug or by its milestone. */
export function isNamed(task: BacklogTaskName, named: ChatNamed): boolean {
  return named.slugs.includes(task.slug) || (task.milestone !== null && named.milestones.includes(task.milestone));
}
