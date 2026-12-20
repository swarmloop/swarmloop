import type { ConversationView } from '../../../contract/backlog/plan-chat';
import { SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { WatchDefinition } from '../../../live/watch-registry';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { ASKING_KINDS, NO_SOURCES, type PartSources } from '../flow-parts';
import { partWatch } from './part-watch';

/** What the conversation of a run is built from: the run's state, the plan chat, the subtasks and the questions asked. */
export const CONVERSATION_SOURCES: PartSources = {
  ...NO_SOURCES,
  columns: ['status', 'currentStep', 'state', 'stateReason', 'mergeOutcome', 'workspace', 'parentRunId'],
  latest: [SUBTASKS_KIND, ARTIFACTS.planChat.kind],
  every: ASKING_KINDS,
  state: true,
};

/** The watched conversation of a run: moved by what the conversation is built from. */
export function conversationWatch(read: (key: string) => Promise<ConversationView>): WatchDefinition {
  return partWatch(read, CONVERSATION_SOURCES);
}
