import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import type { FlowView } from '../../contract/api';
import { readPlanChat, type ConversationView } from '../../contract/backlog/plan-chat';
import { isPlanned } from '../../contract/states/planned';
import { parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import type { RunBrief } from '../../contract/views/run-brief';
import type { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { EventRepository } from '../../history/documents/event.repository';
import type { FlowRepository } from '../../history/documents/flow.repository';
import type { StepEventLog } from '../../history/documents/step-event.log';
import type { DocumentEntity, RunEntity } from '../../history/entities';
import type { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import type { AgentStepRepository } from '../../history/visits/agent-step.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import { parsePassFailure } from '../../history/waits/pass-failure';
import type { LiveHub } from '../../live/live.hub';
import { parkedConflictIn } from '../../pipeline/commands/parked-conflict';
import type { RunFiles } from '../files/run-files';
import type { PipelineService } from '../../pipeline/pipeline.service';
import type { PlannerTurns } from '../../pipeline/planner/turns';
import type { ContainerGate } from '../../sandbox/containers/container-gate';
import { renderProjects, storedProjects } from '../../config/agents/checkout-path';
import { parsePaths } from '../../git/commit-paths';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { epicTotal } from '../../steps/shared/epics/epic-total';
import { openItems } from '../../steps/shared/questions/open-items';
import type { QuestionHolds } from '../../steps/shared/questions/question-holds';
import type { OpenReviewRounds } from '../../steps/shared/review-rounds/open-review-rounds';
import { deliveryEntriesOf, deliveryViews } from '../run-view/delivery';
import { briefOf, latestRevision } from '../run-view/flow/brief';
import { dependencyChips } from '../run-view/flow/dependencies';
import { latest, metrics, phases, returns, runName } from '../run-view/flow/flow';
import { parentOf } from '../run-view/flow/merge-wait';
import { openRelaunch, relaunchViews } from '../../pipeline/relaunch';
import { withRestartWait } from '../run-view/flow/restart-wait';
import { reason, sentence, withSkip } from '../run-view/flow/waiting';
import { mergeRequestViews } from '../run-view/merge-requests';
import { shownRun } from '../run-view/own-state';
import { viewTitle } from '../run-view/run-title';
import { sourceNotes, type TaskNotes } from '../run-view/visits/documents';
import { conversationView } from '../run-view/visits/conversation';
import { launchView } from '../run-view/visits/live';
import { withPlaceChips } from '../run-view/visits/agent-place';
import { latestCommandViews } from '../run-view/visits/visit-parts';
import { documentKinds, FLOW_PARTS, PART_SOURCES, type FlowPartName, type PartSources } from './flow-parts';
import { requireRun, runState } from './run';
import { BRIEF_SOURCES } from './watches/brief-watch';
import { CONVERSATION_SOURCES } from './watches/conversation-watch';
import { tasksAndEta, type TaskSources } from './tasks';

/** What the parts of the run page are built from. */
export interface FlowSources {
  runs: RunRepository;
  documents: DocumentRepository;
  visits: VisitRepository;
  flows: FlowRepository;
  commands: CommandRepository;
  events: EventRepository;
  checkouts: CheckoutRepository;
  stepEventLog: StepEventLog;
  pipeline: PipelineService;
  config: AppConfig;
  clock: Clock;
  checkCommands: CheckCommandRepository;
  backlogs: BacklogRepository;
  holds: QuestionHolds;
  calls: AgentCallRepository;
  dependencies: RunDependencyRepository;
  agentSteps: AgentStepRepository;
  gate: ContainerGate;
  runFiles: RunFiles;
  tasks: TaskSources;
  /** The steps that run no agent: their visits are the stored ones. */
  serverSteps: () => Set<string>;
  live?: LiveHub;
  turns?: PlannerTurns;
  openRounds?: OpenReviewRounds;
}

/** The parts of a page that were built: the keys they own and the values they gave; a key without a value is absent from the page. */
export interface BuiltFlowParts {
  keys: Array<keyof FlowView>;
  values: Partial<FlowView>;
  /** The plan's task notes, when the tasks part was built: what the page's wait notes fall back to. */
  notes: TaskNotes | null;
}

/** The documents and rows one build reads, each read once however many parts need it. */
class PageReads {
  readonly shown: RunEntity;
  private readonly memo = new Map<string, Promise<unknown>>();

  constructor(
    readonly sources: FlowSources,
    readonly run: RunEntity,
    readonly documents: DocumentEntity[],
  ) {
    this.shown = shownRun(run, (held) => sources.pipeline.claimed(held));
  }

  private once<T>(name: string, read: () => Promise<T>): Promise<T> {
    const known = this.memo.get(name);
    if (known) {
      return known as Promise<T>;
    }
    const started = read();
    this.memo.set(name, started);
    return started;
  }

  stats() {
    return this.once('stats', () => this.sources.visits.listStats(this.run.id));
  }

  launches() {
    return this.once('launches', () => this.sources.flows.listFlows(this.run.id));
  }

  loops() {
    return this.once('loops', () => this.sources.events.listLoops(this.run.id));
  }

  children() {
    return this.once('children', () => this.sources.runs.childRuns(this.run));
  }

  checkCommands() {
    return this.once('checkCommands', async () =>
      latestCommandViews(await this.sources.checkCommands.list(this.run.id)),
    );
  }

  label() {
    return this.once('label', async () => (await this.sources.backlogs.labelsFor([this.run.key])).get(this.run.key));
  }

  parent() {
    return this.once('parent', () => parentOf(this.sources.runs, this.sources.documents, this.run));
  }

  /** The open items and the state of the run, read the same way for every part that shows them. */
  state() {
    return this.once('state', async () => {
      const { run, documents, shown } = this;
      const pastes = await this.sources.checkouts.listPastes(run.key);
      const open = await this.sources.holds.mark(
        run,
        openItems(
          run,
          documents,
          pastes.map((paste) => paste.url),
        ),
        documents,
      );
      const state = await runState(this.sources.commands, shown, open, parkedConflictIn(documents, run));
      return { open, state };
    });
  }
}

type PartBuilder = (reads: PageReads) => Partial<FlowView> | Promise<Partial<FlowView>>;

/** Who the run is, where it stands and what it belongs to. */
async function identity(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, documents, shown, sources } = reads;
  const label = await reads.label();
  return {
    key: run.key,
    name: runName(run.key, run.prompt),
    title: viewTitle({ key: run.key, title: run.title, briefHead: run.prompt }, latest(documents, 'requirements')),
    status: shown.status,
    currentStep: run.currentStep,
    updatedAt: run.updatedAt,
    stepStartedAt: run.stepStartedAt,
    ...(await reads.parent()),
    ...(label ? { backlog: label } : {}),
    ...(await dependencyChips(sources.dependencies, sources.runs, run)),
    ...(run.startedBy ? { startedBy: run.startedBy } : {}),
    ...(run.mainAtStart ? { mainAtStart: run.mainAtStart } : {}),
    ...(tookOver(run) ? { ownerSince: run.ownerSince } : {}),
    lastPassFailure: parsePassFailure(run.lastPassFailure),
    workspace: run.workspace === 'removed' ? 'removed' : null,
  };
}

/** True when a person took the run over from machine: the owner changed after the run was made, as a backlog start does not. */
function tookOver(run: RunEntity): run is RunEntity & { ownerSince: string } {
  return run.ownerSince !== null && Date.parse(run.ownerSince) > Date.parse(run.createdAt);
}

/** The merge requests and the delivery of the run. */
function delivery({ run, documents }: PageReads): Partial<FlowView> {
  const entries = deliveryEntriesOf(
    latest(documents, ARTIFACTS.delivery.kind),
    latest(documents, ARTIFACTS.repos.kind),
  );
  return {
    mergeRequests: mergeRequestViews(run.mergeOutcome, latest(documents, ARTIFACTS.mergeRequest.kind), entries),
    delivery: deliveryViews(latest(documents, ARTIFACTS.delivery.kind)),
  };
}

/** Of the brief, only whether the run is planned; the brief and plan have their own read. */
async function brief(reads: PageReads): Promise<Partial<FlowView>> {
  const { state: own } = await reads.state();
  return { brief: { planned: isPlanned(own.state, own.stateReason) } };
}

/** The tasks of a split run, its ETA and its epic total. */
async function tasks(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, documents, shown, sources } = reads;
  const children = await reads.children();
  const planRevision = latestRevision(latest(documents, ARTIFACTS.planChat.kind));
  return {
    ...(await tasksAndEta(sources.tasks, run, documents, children)),
    ...(planRevision ? { planRevision } : {}),
    ...epicTotal(shown, children, (line) => line.spentUsd, sources.clock.now()),
  };
}

/** The state of the run, what it says of it and its open items. */
async function state(reads: PageReads): Promise<Partial<FlowView>> {
  const { documents, shown, sources } = reads;
  const { open, state: own } = await reads.state();
  const stats = await reads.stats();
  return {
    ...own,
    sentence: withSkip(
      sentence(shown, open, documents, stats, sources.config.env.MAX_RETURNS),
      shown.currentStep,
      latest(documents, 'ci_skip'),
    ),
    items: open,
    reason: reason(shown, documents, stats),
  };
}

/** The figures of the run: its time, attempts and spend. */
async function figures(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, shown, sources } = reads;
  const stats = await reads.stats();
  const reportMs = new Map(stats.map((stat) => [stat.id, stat.reportMs]));
  return { metrics: metrics(shown, stats, sources.live?.peaksOf(run.key) ?? { cpuPeak: 0, memPeak: 0 }, reportMs) };
}

/** The phases of the flow with their chips, and the returns, relaunches and check commands they show. */
async function flowPhases(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, documents, shown, sources } = reads;
  const stats = await reads.stats();
  const loops = await reads.loops();
  const checkCommands = await reads.checkCommands();
  const relaunches = relaunchViews(run, await reads.launches(), stats, documents);
  return {
    phases: withRestartWait(
      withPlaceChips(
        await phases(
          shown,
          stats,
          documents,
          { events: sources.stepEventLog, calls: sources.calls },
          loops,
          sources.openRounds?.of(run.key),
          checkCommands,
          openRelaunch(relaunches),
          sources.serverSteps(),
          (key, step) => sources.agentSteps.launches(key, step),
        ),
        sources.gate.agentWait(run.key),
      ),
      run,
    ),
    returns: returns(shown, loops, checkCommands),
    ...(relaunches.length > 0 ? { relaunches } : {}),
    ...(checkCommands.length > 0 ? { checkCommands } : {}),
  };
}

/** The launches of the run, its projects and the paths its commit stages. */
async function launches(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, documents } = reads;
  return {
    launches: (await reads.launches()).map(launchView),
    projects: storedProjects(
      renderProjects([...storedProjects(run.projects), ...storedProjects(latest(documents, 'pending_repos'))]),
    ),
    paths: run.currentStep === 'commit' ? parsePaths(latest(documents, 'commit') ?? '') : [],
  };
}

/** The pictures, attachments and check files of the run. */
async function files({ run, sources }: PageReads): Promise<Partial<FlowView>> {
  return { files: await sources.runFiles.view(run.key) };
}

const BUILDERS: Record<FlowPartName, PartBuilder> = {
  identity,
  delivery,
  brief,
  tasks,
  state,
  metrics: figures,
  phases: flowPhases,
  launches,
  files,
};

/** The documents a view needs: the latest of some kinds, every one of others, oldest first. */
async function documentsOf(sources: FlowSources, run: RunEntity, built: readonly PartSources[]) {
  const kinds = documentKinds(built);
  const latestOnes = await sources.documents.latestDocuments([run.id], kinds.latest);
  const everyOnes = await sources.documents.documentsOfKinds(run.id, kinds.every, kinds.prefixes);
  return [...latestOnes, ...everyOnes].sort((left, right) => left.id - right.id);
}

/** Builds the chosen parts of the page of a run, reading only the documents of the kinds they show. */
export async function buildFlowParts(
  sources: FlowSources,
  key: string,
  parts: ReadonlySet<FlowPartName>,
): Promise<BuiltFlowParts> {
  const run = await requireRun(sources.runs, key);
  const reads = new PageReads(
    sources,
    run,
    await documentsOf(
      sources,
      run,
      [...parts].map((name) => PART_SOURCES[name]),
    ),
  );
  const chosen = FLOW_PARTS.filter((name) => parts.has(name));
  const built = await Promise.all(chosen.map(async (name) => BUILDERS[name](reads)));
  return {
    keys: chosen.flatMap((name) => PART_SOURCES[name].keys),
    values: Object.assign({}, ...built) as Partial<FlowView>,
    notes: chosen.includes('tasks') ? sourceNotes(reads.documents) : null,
  };
}

/** The page with the built parts laid over it: a key a part owns and did not give is gone from the page. */
export function layParts(page: FlowView, built: BuiltFlowParts): FlowView {
  const laid: Partial<Record<keyof FlowView, unknown>> = { ...page };
  for (const key of built.keys) {
    delete laid[key];
  }
  return { ...laid, ...built.values } as FlowView;
}

/** The whole page of a run: every part, built the same way a change builds the parts it touches. */
export async function buildFlowPage(sources: FlowSources, key: string): Promise<{ view: FlowView; notes: TaskNotes }> {
  const { values, notes } = await buildFlowParts(sources, key, new Set(FLOW_PARTS));
  return { view: values as FlowView, notes: notes ?? new Map() };
}

/** The conversation of a run with its planner and the person, built from what the conversation watch is moved by. */
export async function buildConversation(sources: FlowSources, key: string): Promise<ConversationView> {
  const run = await requireRun(sources.runs, key);
  const reads = new PageReads(sources, run, await documentsOf(sources, run, [CONVERSATION_SOURCES]));
  const { documents } = reads;
  const { open, state } = await reads.state();
  return conversationView({
    run,
    split: parseSubtasks(latest(documents, SUBTASKS_KIND)).length > 0,
    state: state.state,
    reason: state.stateReason,
    outcome: state.outcome,
    parentKey: (await reads.parent()).parentKey,
    items: open,
    log: readPlanChat(latest(documents, ARTIFACTS.planChat.kind)),
    replying: sources.turns?.replying(key) ?? false,
    documents,
  });
}

/** The brief of a run: the prompt, the instructions added later and, for a planned task, the planner's last change. */
export async function buildBrief(sources: FlowSources, key: string): Promise<RunBrief> {
  const run = await requireRun(sources.runs, key);
  const reads = new PageReads(sources, run, await documentsOf(sources, run, [BRIEF_SOURCES]));
  const { state: own } = await reads.state();
  const label = await reads.label();
  const change =
    isPlanned(own.state, own.stateReason) && run.backlogId !== null && run.taskId !== null
      ? await sources.backlogs.lastDescriptionChange(run.backlogId, run.taskId)
      : null;
  return briefOf({ run, documents: reads.documents, backlog: label?.name, change });
}
