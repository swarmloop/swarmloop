import type { ConversationView } from '../../../contract/backlog/plan-chat';
import type { WatchDefinition } from '../../../live/watch-registry';
import { partWatch } from './part-watch';

/** The watched conversation of a run: moved by what its part of the run page is built from. */
export function conversationWatch(read: (key: string) => Promise<ConversationView>): WatchDefinition {
  return partWatch(read, ['conversation']);
}
