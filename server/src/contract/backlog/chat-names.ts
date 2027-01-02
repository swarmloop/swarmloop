import type { BacklogEventView, BacklogTaskName } from './backlog';
import type { BacklogMessageView } from './chat';

/** The tasks a chat names, by slug. */
export interface ChatNamed {
  slugs: string[];
}

/**
 * What the events and messages of a chat name: the `task` fact and the comma list of the `tasks` fact of an event, the
 * tasks a message offers. The chat carries the names of exactly these tasks.
 */
export function chatNamed(events: readonly BacklogEventView[], messages: readonly BacklogMessageView[]): ChatNamed {
  const offers = messages.flatMap((message) => message.offers);
  return {
    slugs: [
      ...events.flatMap(({ facts }) => [
        ...(facts.task ? [facts.task] : []),
        ...(facts.tasks ?? '').split(', ').filter((slug) => slug !== ''),
      ]),
      ...offers.map((offer) => offer.task),
    ],
  };
}

/** True for a task the chat names, by its slug. */
export function isNamed(task: BacklogTaskName, named: ChatNamed): boolean {
  return named.slugs.includes(task.slug);
}
