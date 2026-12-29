import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import type { CheckCommandView, FlowItem, FlowView } from '../../contract/api';
import type { RunBacklog } from '../../contract/backlog/backlog';
import { isPlanned } from '../../contract/states/planned';
import type { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import type { CheckoutRepository } from '../../history/accounts/checkout.repository';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { CheckCommandRepository } from '../../history/commands/check-command.repository';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { EventRepository } from '../../history/documents/event.repository';
import type { FlowRepository } from '../../history/documents/flow.repository';
import type { StepEventLog } from '../../history/documents/step-event.log';
import type {
  CommandEntity,
  DocumentEntity,
  FlowEntity,
  LoopEventEntity,
  RunEntity,
  StepStatEntity,
} from '../../history/entities';
import type { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import type { ListedRun, RunRow } from '../../history/runs/reads/listed-runs';
import type { AgentStepRepository } from '../../history/visits/agent-step.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import { parsePassFailure } from '../../history/waits/pass-failure';
import type { LiveHub } from '../../live/live.hub';
import { parkedConflictIn } from '../../pipeline/commands/parked-conflict';
import { REASON } from '../../contract/states/run-state';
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
import { latestRevision } from '../run-view/flow/brief';
import { dependencyChips } from '../run-view/flow/dependencies';
import { latest, metrics, phases, returns, runName } from '../run-view/flow/flow';
import { parentOf } from '../run-view/flow/merge-wait';
import { openRelaunch, relaunchViews } from '../../pipeline/relaunch';
import { reason, sentence, withSkip } from '../run-view/flow/waiting';
import { mergeRequestViews } from '../run-view/merge-requests';
import { heldCommands, shownRun } from '../run-view/own-state';
import { heldDocuments } from '../run-view/flow/task-runs';
import { viewTitle } from '../run-view/run-title';
import { sourceNotes, type TaskNotes } from '../run-view/visits/documents';
import { launchView } from '../run-view/visits/live';
import { withPlaceChips } from '../run-view/visits/agent-place';
import { latestCommandViews } from '../run-view/visits/visit-parts';
import { FLOW_PARTS, pageDocumentsOf, PART_SOURCES, type FlowPartName } from './flow-parts';
import { requireListedRun, runState } from './run';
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

/** The open items and the state of a run, worked out from its row and its documents. */
export interface PageState {
  open: FlowItem[];
  state: Awaited<ReturnType<typeof runState>>;
}

/** The documents and rows one build reads, each read once however many parts need it. */
export class PageReads {
  readonly shown: ListedRun;
  private readonly memo = new Map<string, Promise<unknown>>();

  constructor(
    readonly sources: FlowSources,
    readonly run: ListedRun,
    readonly documents: DocumentEntity[],
    /** The subtasks' runs of a split run, and the documents their lines show, when the page builds its tasks. */
    readonly epic: { children: ListedRun[]; documents: DocumentEntity[] } = { children: [], documents: [] },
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

  stats(): Promise<StepStatEntity[]> {
    return this.once('stats', () => this.sources.visits.listStats(this.run.id));
  }

  launches(): Promise<FlowEntity[]> {
    return this.once('launches', () => this.sources.flows.listFlows(this.run.id));
  }

  /** How many launches each step of the run had, read when the first step asks. */
  launchCounts(): Promise<Map<string, number>> {
    return this.once('launchCounts', () => this.sources.agentSteps.launchesOf(this.run.key));
  }

  loops(): Promise<LoopEventEntity[]> {
    return this.once('loops', () => this.sources.events.listLoops(this.run.id));
  }

  /** The pending commands of the run and of its subtasks' runs, by run id, in one read. */
  pending(): Promise<Map<number, CommandEntity[]>> {
    return this.once('pending', () =>
      this.sources.commands.pendingOf([this.run.id, ...this.epic.children.map(({ id }) => id)]),
    );
  }

  checkCommands(): Promise<CheckCommandView[]> {
    return this.once('checkCommands', async () =>
      latestCommandViews(await this.sources.checkCommands.list(this.run.id)),
    );
  }

  label(): Promise<RunBacklog | undefined> {
    return this.once('label', () => this.sources.runs.labelOf(this.run));
  }

  /** The parent row of a subtask, read once for its link and for its epic's backlog; null for a run with no parent. */
  parentRun(): Promise<RunEntity | null> {
    return this.once('parentRun', async () =>
      typeof this.run.parentRunId === 'number' ? this.sources.runs.findById(this.run.parentRunId) : null,
    );
  }

  /** The name of a part's epic's backlog, read for a part that holds no backlog of its own and for no other run. */
  epicBacklog(): Promise<string | undefined> {
    return this.once('epicBacklog', async () => {
      if (this.run.parentRunId === null || this.run.backlogId !== null) return undefined;
      const parent = await this.parentRun();
      return parent ? (await this.sources.runs.labelOf(parent))?.name : undefined;
    });
  }

  parent(): Promise<{ parentKey?: string; mergeWait?: string }> {
    return this.once('parent', async () => parentOf(this.sources.documents, this.run, await this.parentRun()));
  }

  /** The open items and the state of the run, read the same way for every part that shows them. */
  state(): Promise<PageState> {
    return this.once('state', async () =>
      pageState(this.sources, this.run, this.documents, heldCommands(await this.pending())),
    );
  }
}

/** The open items and the state of a run, as the run page shows them, from its row (the brief is not needed) and its documents. */
export async function pageState(
  sources: FlowSources,
  run: RunRow,
  documents: DocumentEntity[],
  commands: Pick<CommandRepository, 'pending'> = sources.commands,
): Promise<PageState> {
  const shown = shownRun(run, (held) => sources.pipeline.claimed(held));
  const pastes = await sources.checkouts.listPastes(run.key);
  const open = await sources.holds.mark(
    run,
    openItems(
      run,
      documents,
      pastes.map((paste) => paste.url),
    ),
    documents,
  );
  const leaving = sources.pipeline.leaving(run.key);
  const state = await runState(commands, shown, open, parkedConflictIn(documents, run), leaving);
  return { open, state };
}

type PartBuilder = (reads: PageReads) => Partial<FlowView> | Promise<Partial<FlowView>>;

/** Who the run is, where it stands and what it belongs to. */
async function identity(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, documents, shown, sources } = reads;
  const label = await reads.label();
  const epicBacklog = await reads.epicBacklog();
  return {
    key: run.key,
    name: runName(run.key, run.briefHead),
    title: viewTitle({ key: run.key, title: run.title, briefHead: run.briefHead }, latest(documents, 'requirements')),
    status: shown.status,
    currentStep: run.currentStep,
    updatedAt: run.updatedAt,
    stepStartedAt: run.stepStartedAt,
    ...(await reads.parent()),
    ...(label ? { backlog: label } : {}),
    ...(epicBacklog ? { epicBacklog } : {}),
    ...(await dependencyChips(sources.dependencies, sources.runs, run)),
    ...(run.startedBy ? { startedBy: run.startedBy } : {}),
    ...(run.mainAtStart ? { mainAtStart: run.mainAtStart } : {}),
    ...(tookOver(run) ? { ownerSince: run.ownerSince } : {}),
    lastPassFailure: parsePassFailure(run.lastPassFailure),
    workspace: run.workspace === 'removed' ? 'removed' : null,
  };
}

/** True when a person took the run over from machine: the owner changed after the run was made, as a backlog start does not. */
function tookOver(run: RunRow): run is RunRow & { ownerSince: string } {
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
  const { children } = reads.epic;
  const held = {
    ...sources.tasks,
    commands: heldCommands(await reads.pending()),
    documents: heldDocuments(reads.epic.documents),
  };
  const planRevision = latestRevision(latest(documents, ARTIFACTS.planChat.kind));
  const total = epicTotal(shown, children, sources.clock.now()).epic;
  return {
    ...(await tasksAndEta(held, run, documents, children)),
    ...(planRevision ? { planRevision } : {}),
    ...(total ? { epic: { ...total, workedMs: shown.subtasksActiveMs } } : {}),
  };
}

/** The state of the run, what it says of it and its open items. */
async function state(reads: PageReads): Promise<Partial<FlowView>> {
  const { documents, shown, sources } = reads;
  const { open, state: own } = await reads.state();
  const stats = await reads.stats();
  const said =
    own.stateReason?.code === REASON.leaving
      ? own.stateReason.message
      : withSkip(
          sentence(shown, open, documents, stats, sources.config.env.MAX_RETURNS),
          shown.currentStep,
          latest(documents, 'ci_skip'),
        );
  return {
    ...own,
    sentence: said,
    items: open,
    reason: reason(shown, documents, stats),
  };
}

/** The figures of the run: its time, attempts and spend. */
async function figures(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, shown, sources } = reads;
  const stats = await reads.stats();
  return { metrics: metrics(shown, stats, sources.live?.peaksOf(run.key) ?? { cpuPeak: 0, memPeak: 0 }) };
}

/** The phases of the flow with their chips, and the returns, relaunches and check commands they show. */
async function flowPhases(reads: PageReads): Promise<Partial<FlowView>> {
  const { run, documents, shown, sources } = reads;
  const stats = await reads.stats();
  const loops = await reads.loops();
  const checkCommands = await reads.checkCommands();
  const relaunches = relaunchViews(run, await reads.launches(), stats, documents);
  return {
    phases: withPlaceChips(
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
        async (_key, step) => (await reads.launchCounts()).get(step) ?? 0,
      ),
      sources.gate.agentWait(run.key),
    ),
    returns: returns(shown, loops, checkCommands, await reads.stats()),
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
  return { files: await sources.runFiles.filesOf(run.key) };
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

/** Builds the chosen parts of the page of a run, reading only the documents of the kinds they show. */
export async function buildFlowParts(
  sources: FlowSources,
  key: string,
  parts: ReadonlySet<FlowPartName>,
): Promise<BuiltFlowParts> {
  const run = await requireListedRun(sources.runs, key);
  const children = parts.has('tasks') ? await sources.runs.listedChildRuns(run) : [];
  const { own, ofChildren } = await pageDocumentsOf(
    sources,
    run,
    [...parts].map((name) => PART_SOURCES[name]),
    children,
  );
  const reads = new PageReads(sources, run, own, { children, documents: ofChildren });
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
