import { readPlanChat, type ConversationView } from '../../contract/backlog/plan-chat';
import { isPlanned } from '../../contract/states/planned';
import { parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import type { RunBrief, RunBriefView } from '../../contract/views/run-brief';
import type { BacklogEventRecord } from '../../history/backlog/writers';
import type { DocumentEntity, RunEntity } from '../../history/entities';
import type { ListedRun, RunRow } from '../../history/runs/reads/listed-runs';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { briefOf, briefViewOf, INSTRUCTIONS_PREFIX } from '../run-view/flow/brief';
import { latest } from '../run-view/flow/flow';
import { conversationView } from '../run-view/visits/conversation';
import { documentsOf, pageState, type FlowSources, type PageReads, type PageState } from './flow-page';
import { ASKING_KINDS, NO_SOURCES, type PartSources } from './flow-parts';
import { requireListedRun, requireRun } from './run';
import type { DocumentReads } from './watches/part-watch';

/** What the conversation of a run is built from: the run's state, the plan chat, the subtasks and the questions asked. */
export const CONVERSATION_SOURCES: PartSources = {
  ...NO_SOURCES,
  columns: ['status', 'currentStep', 'state', 'stateReason', 'mergeOutcome', 'workspace', 'parentRunId'],
  latest: [SUBTASKS_KIND, ARTIFACTS.planChat.kind],
  every: ASKING_KINDS,
  state: true,
};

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

/** The name of the backlog a run belongs to, when it does. */
type Label = Awaited<ReturnType<PageReads['label']>>;

/** What the conversation of a run is built from, as its watch keeps it. */
export interface ConversationSources {
  run: ListedRun;
  documents: DocumentEntity[];
  state: PageState;
  parentKey: string | undefined;
}

/** What the brief of a run is built from, as its watch keeps it. */
export interface BriefSources {
  run: RunEntity;
  documents: DocumentEntity[];
  state: PageState;
  label: Label;
  /** The planner's last change of the description; read only while the run is planned. */
  change: BacklogEventRecord | null;
}

/** The reads of one part of what a conversation or a brief is built from. */
export interface PageViewReads {
  documents: DocumentReads;
  runRow: (key: string) => Promise<RunEntity>;
  listedRow: (key: string) => Promise<ListedRun>;
  stateOf: (run: RunRow, documents: DocumentEntity[]) => Promise<PageState>;
  parentKeyOf: (run: RunRow) => Promise<string | undefined>;
  labelOf: (run: RunRow) => Promise<Label>;
  descriptionChangeOf: (run: RunRow, state: PageState) => Promise<BacklogEventRecord | null>;
  replying: (key: string) => boolean;
  conversation: (key: string) => Promise<ConversationSources>;
  brief: (key: string) => Promise<BriefSources>;
}

/** The reads of the conversation and the brief of a run over the page's sources, for the route and for the watches. */
export function pageViewReads(sources: FlowSources): PageViewReads {
  const reads: PageViewReads = {
    documents: sources.documents,
    runRow: (key) => requireRun(sources.runs, key),
    listedRow: (key) => requireListedRun(sources.runs, key),
    stateOf: (run, documents) => pageState(sources, run, documents),
    parentKeyOf: async (run) =>
      typeof run.parentRunId === 'number'
        ? (await sources.runs.listedRuns({ id: run.parentRunId }))[0]?.key
        : undefined,
    labelOf: async (run) => (await sources.backlogs.labelsFor([run.key])).get(run.key),
    descriptionChangeOf: async (run, { state }) =>
      isPlanned(state.state, state.stateReason) && run.backlogId !== null && run.taskId !== null
        ? sources.backlogs.lastDescriptionChange(run.backlogId, run.taskId)
        : null,
    replying: (key) => sources.turns?.replying(key) ?? false,
    conversation: async (key) => {
      const run = await reads.listedRow(key);
      const documents = await documentsOf(sources, run, [CONVERSATION_SOURCES]);
      return {
        run,
        documents,
        state: await reads.stateOf(run, documents),
        parentKey: await reads.parentKeyOf(run),
      };
    },
    brief: async (key) => {
      const run = await requireRun(sources.runs, key);
      const documents = await documentsOf(sources, run, [BRIEF_SOURCES]);
      const state = await reads.stateOf(run, documents);
      return {
        run,
        documents,
        state,
        label: await reads.labelOf(run),
        change: await reads.descriptionChangeOf(run, state),
      };
    },
  };
  return reads;
}

/** The conversation of a run with its planner and the person, built from what the conversation watch keeps. */
export function conversationFrom(
  { run, documents, state: { open, state }, parentKey }: ConversationSources,
  replying: boolean,
): ConversationView {
  return conversationView({
    run,
    split: parseSubtasks(latest(documents, SUBTASKS_KIND)).length > 0,
    state: state.state,
    reason: state.stateReason,
    outcome: state.outcome,
    parentKey,
    items: open,
    log: readPlanChat(latest(documents, ARTIFACTS.planChat.kind)),
    replying,
    documents,
  });
}

/** The brief of a run: the prompt, the instructions added later and, for a planned task, the planner's last change. */
function briefFrom({ run, documents, label, change }: BriefSources): RunBrief {
  return briefOf({ run, documents, backlog: label?.name, change });
}

/** The brief with the plan made of it, the plan's latest revision and, for an epic, the contract's decisions. */
export function briefViewFrom(kept: BriefSources): RunBriefView {
  return briefViewOf(briefFrom(kept), kept.documents);
}

/** The conversation of a run with its planner and the person. */
export async function buildConversation(sources: FlowSources, key: string): Promise<ConversationView> {
  const reads = pageViewReads(sources);
  return conversationFrom(await reads.conversation(key), reads.replying(key));
}

/** The brief of a run. */
export async function buildBrief(sources: FlowSources, key: string): Promise<RunBrief> {
  return briefFrom(await pageViewReads(sources).brief(key));
}
