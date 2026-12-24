import { Injectable, NotFoundException, Optional, type OnModuleDestroy } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { SharedBuilds } from '../../core/runtime/shared-builds';
import { RunEntity } from '../../history/entities';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import { AgentCallTextRepository } from '../../history/agent-calls/agent-call-text.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { CommandRepository } from '../../history/commands/command.repository';
import { CheckCommandRepository } from '../../history/commands/check-command.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { StepEventLog } from '../../history/documents/step-event.log';
import { reviewRunning, runningVisit, type StepVisitDeps } from './step-visits';
import { readStepDetail, type StepDetailSources } from './step-detail';
import { LiveHub } from '../../live/live.hub';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { PipelineService } from '../../pipeline/pipeline.service';
import { StepRegistry } from '../../steps/step.registry';
import type { AgentCallTextsView } from '../../contract/steps/agent-call';
import type { RawLogPage } from '../../contract/readable-log/raw-page';
import type { StepEventPage } from '../../contract/steps/step-events';
import { DocumentView, FlowView, LogPage, StepView } from '../../contract/api';
import type { ConversationView } from '../../contract/backlog/plan-chat';
import type { RunBriefView } from '../../contract/views/run-brief';
import { BRIEF_VIEW_KINDS, briefViewOf } from '../run-view/flow/brief';
import { conversationWatch } from './watches/conversation-watch';
import { briefWatch } from './watches/brief-watch';
import type { TaskNotes } from '../run-view/visits/documents';
import { ReviewerSteps } from '../run-view/visits/reviewer-steps';
import { eventPaging, requireListedRun, requireRun, stepMeta } from './run';
import { readCheckLog, readStepLog } from './log';
import { readRawLog } from './raw-log';
import { transcriptWatch } from './watches/transcript-watch';
import { RunFiles } from '../files/run-files';
import { stepWatch } from './watches/step-watch';
import { LiveWatches } from '../../live/watch-registry';
import { QuestionHolds } from '../../steps/shared/questions/question-holds';
import type { RunsPage, RunsQuery } from '../../contract/views/run-list';
import { RunListRows } from './run-list/rows';
import { EtaSummary } from '../../pipeline/eta-summary';
import { storedLines, type StoredLine } from '../run-view/flow/task-runs';
import { sectionOf, type TaskSection, type TaskSources } from './tasks';
import { buildFlowPage, buildFlowParts, type BuiltFlowParts, type FlowSources } from './flow-page';
import { buildBrief, buildConversation, pageViewReads } from './page-views';
import type { FlowPartName } from './flow-parts';
import { pageOf } from './run-list/page';
import { runsWatch } from './run-list/runs-watch';
import { readCallTexts } from './call-texts';
import { PlannerTurns } from '../../pipeline/planner/turns';
import { RunReport } from '../../steps/shared/reports/run-report';
import { OpenReviewRounds } from '../../steps/shared/review-rounds/open-review-rounds';
export { requireRun } from './run';

@Injectable()
export class RunQueriesService implements OnModuleDestroy {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly visits: VisitRepository,
    private readonly flows: FlowRepository,
    private readonly commands: CommandRepository,
    private readonly events: EventRepository,
    private readonly checkouts: CheckoutRepository,
    private readonly stepEventLog: StepEventLog,
    private readonly pipeline: PipelineService,
    private readonly registry: StepRegistry,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly checkCommands: CheckCommandRepository,
    private readonly runReport: RunReport,
    private readonly backlogs: BacklogRepository,
    private readonly rows: RunListRows,
    private readonly etaSummary: EtaSummary,
    private readonly holds: QuestionHolds,
    private readonly calls: AgentCallRepository,
    private readonly dependencies: RunDependencyRepository,
    private readonly callTextRows: AgentCallTextRepository,
    private readonly agentSteps: AgentStepRepository,
    private readonly runFiles: RunFiles,
    @Optional() private readonly live?: LiveHub,
    @Optional() private readonly gate: ContainerGate = new ContainerGate(),
    @Optional() private readonly turns?: PlannerTurns,
    @Optional() private readonly openRounds?: OpenReviewRounds,
    @Optional() watches?: LiveWatches,
  ) {
    watches?.define(
      'step',
      stepWatch(() => this.stepSources()),
    );
    watches?.define('conversation', conversationWatch(pageViewReads(this.flowSources())));
    watches?.define('brief', briefWatch(pageViewReads(this.flowSources())));
    watches?.define(
      'runs',
      runsWatch(async () => this.rows.latest() ?? (await this.rows.read()).view.runs),
    );
    watches?.define(
      'transcript',
      transcriptWatch((key, step, attempt, query) => this.rawLog(key, step, attempt, query)),
    );
    this.reviewers = new ReviewerSteps({
      runs,
      documents,
      visits,
      calls,
      events: stepEventLog,
      config,
      live,
      reviewRunning: (run) => reviewRunning(this.visitDeps(), run),
      runningVisit: (run, name, previousAttempt, samples) =>
        runningVisit(this.visitDeps(), run, name, previousAttempt, samples),
      meta: (run, name) => this.meta(run, name),
    });
    this.stops = live
      ? [
          live.onChanged((change) => this.pages.moved(change.key)),
          live.onEvents((entry) => this.pages.moved(entry.key)),
          live.onSpend((key) => this.pages.moved(key)),
        ]
      : [];
  }

  private readonly reviewers: ReviewerSteps;
  /** Reads of one run page that run at once share one build; an announcement for the run ends the sharing. */
  private readonly pages = new SharedBuilds<{ view: FlowView; notes: TaskNotes }>();
  private readonly stops: Array<() => void>;

  onModuleDestroy(): void {
    this.stops.forEach((stop) => stop());
  }

  async list(query: RunsQuery = { part: 'active', q: '' }): Promise<RunsPage> {
    return pageOf((await this.rows.read()).view.runs, query);
  }

  async flow(key: string): Promise<FlowView> {
    return (await this.flowWithNotes(key)).view;
  }

  /** The whole page of a run with the plan's task notes it was built with; reads at the same time share one build. */
  flowWithNotes(key: string): Promise<{ view: FlowView; notes: TaskNotes }> {
    return this.pages.share(key, () => buildFlowPage(this.flowSources(), key));
  }

  /** Only the parts of the run page that a change touches, to lay over the page a room has. */
  flowParts(key: string, parts: ReadonlySet<FlowPartName>): Promise<BuiltFlowParts> {
    return buildFlowParts(this.flowSources(), key, parts);
  }

  /** The conversation of a run with its planner and the person. */
  conversation(key: string): Promise<ConversationView> {
    return buildConversation(this.flowSources(), key);
  }

  /** The brief of a run with its plan, the plan's latest revision and, for an epic, the contract's decisions. */
  async brief(key: string): Promise<RunBriefView> {
    const run = await requireRun(this.runs, key);
    const brief = await buildBrief(this.flowSources(), key);
    const documents = await this.documents.latestDocuments([run.id], [...BRIEF_VIEW_KINDS]);
    return briefViewOf(brief, documents);
  }

  /** The latest stored document of one kind of a run; a missing run or kind is not found. */
  async document(key: string, kind: string): Promise<DocumentView> {
    const found = await this.documents.latestDocument(key, kind);
    if (!found) {
      throw new NotFoundException(`${key} has no ${kind} document`);
    }
    return { kind, body: found.body, createdAt: found.createdAt };
  }

  /** The task section of the run page: its tasks, ETA and epic total, built as `flow` builds them, with the plan's notes. */
  async tasks(key: string): Promise<{ section: TaskSection; notes: TaskNotes }> {
    const built = await this.flowParts(key, new Set<FlowPartName>(['tasks']));
    return { section: sectionOf(built.values as FlowView), notes: built.notes ?? new Map() };
  }

  /** The parts of the lines of these subtask runs that only their documents give, read for the rows of a live update. */
  async storedLines(keys: string[]): Promise<Map<string, StoredLine>> {
    const found = await Promise.all(keys.map((key) => this.runs.findRun(key)));
    return storedLines(
      this.visits,
      this.documents,
      found.filter((run): run is RunEntity => run !== null),
    );
  }

  private flowSources(): FlowSources {
    return {
      runs: this.runs,
      documents: this.documents,
      visits: this.visits,
      flows: this.flows,
      commands: this.commands,
      events: this.events,
      checkouts: this.checkouts,
      stepEventLog: this.stepEventLog,
      pipeline: this.pipeline,
      config: this.config,
      clock: this.clock,
      checkCommands: this.checkCommands,
      backlogs: this.backlogs,
      holds: this.holds,
      calls: this.calls,
      dependencies: this.dependencies,
      agentSteps: this.agentSteps,
      gate: this.gate,
      runFiles: this.runFiles,
      tasks: this.taskSources(),
      serverSteps: () => this.serverSteps(),
      live: this.live,
      turns: this.turns,
      openRounds: this.openRounds,
    };
  }

  /** The steps that run no agent: their visits are the stored ones. */
  private serverSteps(): Set<string> {
    return new Set(
      this.registry
        .describe(this.config.env)
        .filter((entry) => entry.kind === 'server')
        .map((entry) => entry.name),
    );
  }

  private taskSources(): TaskSources {
    return {
      visits: this.visits,
      documents: this.documents,
      commands: this.commands,
      pipeline: this.pipeline,
      clock: this.clock,
      etaSummary: this.etaSummary,
    };
  }

  /** The events of a run, oldest first. `after` is a `seq`; `limit` is at most 500. */
  async stepEventPage(key: string, query: { step?: string; after?: string; limit?: string }): Promise<StepEventPage> {
    const run = await requireListedRun(this.runs, key);
    return this.stepEventLog.page(run.id, eventPaging(query));
  }

  async stepLog(
    key: string,
    step: string,
    attempt: string | null,
    query: { before?: string; size?: string; command?: string; messages?: string } = {},
  ): Promise<LogPage> {
    const at = attempt || null;
    return query.command === undefined
      ? readStepLog(this.runs, this.config, key, step, query)
      : readCheckLog(this.runs, this.checkCommands, this.config, key, at, query.command, query);
  }

  /** One page of an attempt's raw log from its stored events, read when a person opens the log. */
  rawLog(
    key: string,
    step: string,
    attempt: string | null,
    query: { before?: string; after?: string; limit?: string } = {},
  ): Promise<RawLogPage> {
    return readRawLog({ runs: this.runs, visits: this.visits, events: this.stepEventLog }, key, step, attempt, query);
  }

  async step(key: string, name: string): Promise<StepView> {
    return readStepDetail(this.stepSources(), key, name);
  }

  /** What the page of a step reads from, for the route and for the watch. */
  private stepSources(): StepDetailSources {
    return {
      runs: this.runs,
      documents: this.documents,
      visits: this.visits,
      checkCommands: this.checkCommands,
      runReport: this.runReport,
      reviewers: this.reviewers,
      visitDeps: this.visitDeps(),
      config: this.config,
      clock: this.clock,
      meta: (run, step) => this.meta(run, step),
    };
  }

  /** The prompt and answer of one launch of a run, read when a person opens it. */
  callTexts(key: string, id: number): Promise<AgentCallTextsView> {
    return readCallTexts(
      { runs: this.runs, visits: this.visits, calls: this.calls, texts: this.callTextRows },
      key,
      id,
    );
  }

  private visitDeps(): StepVisitDeps {
    return {
      events: this.stepEventLog,
      clock: this.clock,
      pipeline: this.pipeline,
      visits: this.visits,
      live: this.live,
    };
  }

  private meta(run: RunEntity, name: string): ReturnType<typeof stepMeta> {
    return stepMeta(this.registry, this.stepEventLog, this.config.env, run, name);
  }
}
