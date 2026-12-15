import type { LiveBacklog } from '@contract/backlog/chat';

/** What the backlog handling of the store holds. */
interface BacklogState {
  /** Per backlog, when its newest planner or person message was written, from the `backlog` events that carried one. */
  lastMessageAt: Record<string, string>;
}

/** The patch for a `backlog` event: the time of the backlog's newest message, when the event has one. */
export function onBacklog(state: BacklogState, entry: LiveBacklog): Partial<BacklogState> {
  return entry.message ? { lastMessageAt: { ...state.lastMessageAt, [entry.backlog]: entry.message.createdAt } } : {};
}
