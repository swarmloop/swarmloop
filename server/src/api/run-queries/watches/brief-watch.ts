import { SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { RunBriefView } from '../../../contract/views/run-brief';
import type { WatchDefinition } from '../../../live/watch-registry';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { INSTRUCTIONS_PREFIX } from '../../run-view/flow/brief';
import { NO_SOURCES, type PartSources } from '../flow-parts';
import { partWatch } from './part-watch';

/** What the brief and plan of a run are built from: its prompt and state, the instructions, the plan and the contract. */
export const BRIEF_SOURCES: PartSources = {
  ...NO_SOURCES,
  columns: [
    'prompt',
    'state',
    'stateReason',
    'status',
    'currentStep',
    'mergeOutcome',
    'taskId',
    'taskRevision',
    'backlogId',
  ],
  latest: ['requirements', ARTIFACTS.planChat.kind, 'contract', SUBTASKS_KIND],
  prefixes: [INSTRUCTIONS_PREFIX],
  state: true,
  label: true,
};

/** The watched brief and plan of a run: moved by what they are built from, not by what the run spends. */
export function briefWatch(read: (key: string) => Promise<RunBriefView>): WatchDefinition {
  return partWatch(read, BRIEF_SOURCES);
}
