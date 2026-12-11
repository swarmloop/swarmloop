import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { RunEntity, type DocumentEntity } from '../../history/entities';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import { RunWaitLog } from '../../history/waits/run-wait.log';
import { DocumentRepository } from '../../history/documents/document.repository';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { AgentCallTextRepository } from '../../history/agent-calls/agent-call-text.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { CommandRepository } from '../../history/commands/command.repository';
import { CheckCommandRepository } from '../../history/commands/check-command.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { StepEventLog } from '../../history/documents/step-event.log';
import { root } from '../../history/files/run-paths';
import { LiveHub } from '../../live/live.hub';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { parkedConflictIn } from '../../pipeline/commands/parked-conflict';
import { PipelineService } from '../../pipeline/pipeline.service';
import { StepRegistry } from '../../steps/step.registry';
import { isStep } from '../../core/errors/pipeline-result';
import { isReviewStep } from '../../contract/steps/steps';
import { parsePaths } from '../../git/commit-paths';
import { renderProjects, storedProjects } from '../../config/agents/checkout-path';
import type { AgentCallTextsView } from '../../contract/steps/agent-call';
import type { StepEventPage } from '../../contract/steps/step-events';
import { FlowView, HistoryView, StepView, VisitView } from '../../contract/api';
import type { LiveSample } from '../../contract/views/live';
import { withPlaceChips } from '../run-view/visits/agent-place';
import { withRestartWait } from '../run-view/flow/restart-wait';
import { parentOf } from '../run-view/flow/merge-wait';
import { epicTotal } from '../../steps/shared/epics/epic-total';
import { STEP_KINDS } from '../run-view/run-view.types';
import { latest, metrics, phases, returns, runName } from '../run-view/flow/flow';
import { openRelaunch, relaunchViews } from '../run-view/flow/relaunch';
import { briefOf } from '../run-view/flow/brief';
import { dependencyChips } from '../run-view/flow/dependencies';
import { isPlanned } from '../../contract/states/planned';
import { reason, sentence, withSkip } from '../run-view/flow/waiting';
import { withReturnNotes } from '../run-view/visits/documents';
import { storedVisits } from '../run-view/visits/stored-visits';
import { deliveryEntriesOf, deliveryViews } from '../run-view/delivery';
import { mergeRequestViews } from '../run-view/merge-requests';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { shownRun } from '../run-view/own-state';
import { ReviewerSteps } from '../run-view/visits/reviewer-steps';
import { launchView, liveVisit } from '../run-view/visits/live';
import { commandViewsOf, latestCommandViews, reviewChecks } from '../run-view/visits/visit-parts';
import { eventPaging, requireRun, runState, stepMeta } from './run';
import { type LogRead, outputsOf, readCheckLog, readStepLog } from './log';
import { openItems } from '../../steps/shared/questions/open-items';
import { QuestionHolds } from '../../steps/shared/questions/question-holds';
import { viewTitle } from '../run-view/run-title';
import type { Part, RunsPage } from '../../contract/views/run-list';
import { RunListRows } from './run-list-rows';
import { EtaSummary } from '../../pipeline/eta-summary';
import { tasksAndEta, type TaskSection, type TaskSources } from './tasks';
import { pageOf } from './run-list-page';
import { readHistory } from './history';
import { readCallTexts } from './call-texts';
import { loggedUsage } from './spend';
import { spendLookup } from '../../steps/shared/limits/run-spend';
import { parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import { conversationView } from '../run-view/visits/conversation';
import { readPlanChat } from '../../contract/backlog/plan-chat';
import { PlannerTurns } from '../../pipeline/planner/turns';
import { RunReport } from '../../steps/shared/reports/run-report';
import { OpenReviewRounds } from '../../steps/shared/review-rounds/open-review-rounds';
export { requireRun } from './run';

@Injectable()
export class RunQueriesService {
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
    private readonly waitLog: RunWaitLog,
    private readonly etaSummary: EtaSummary,
    private readonly holds: QuestionHolds,
    private readonly calls: AgentCallRepository,
    private readonly dependencies: RunDependencyRepository,
    private readonly callTextRows: AgentCallTextRepository,
    @Optional() private readonly live?: LiveHub,
    @Optional() private readonly gate: ContainerGate = new ContainerGate(),
    @Optional() private readonly turns?: PlannerTurns,
    @Optional() private readonly openRounds?: OpenReviewRounds,
  ) {
    this.reviewers = new ReviewerSteps({
      runs,
      documents,
      visits,
      calls,
      config,
      live,
      reviewRunning: (run) => this.reviewRunning(run),
      runningVisit: (run, name, previousAttempt, samples) => this.runningVisit(run, name, previousAttempt, samples),
      meta: (run, name) => this.meta(run, name),
    });
  }

  private readonly reviewers: ReviewerSteps;

  async list(query: { part: Part; q: string; cursor?: string } = { part: 'active', q: '' }): Promise<RunsPage> {
    return pageOf((await this.rows.read()).view.runs, query);
  }

  async flow(key: string): Promise<FlowView> {
    const run = await requireRun(this.runs, key);
    const documents = await this.documents.listDocuments(run.id);
    const stats = await this.visits.listStats(run.id);
    const launches = await this.flows.listFlows(run.id);
    const { open, shown, state } = await this.ownState(run, documents);
    const maxReturns = this.config.env.MAX_RETURNS;
    const reportMs = await this.visits.codeReviewReportMs(run.id);
    const children = await this.runs.children(run);
    const loops = await this.events.listLoops(run.id);
    const checkCommands = latestCommandViews(await this.checkCommands.list(run.id));
    const label = (await this.backlogs.labelsFor([run.key])).get(run.key);
    const parent = await parentOf(this.runs, this.documents, run);
    const relaunches = relaunchViews(run, launches, stats, documents);
    const delivery = deliveryEntriesOf(
      latest(documents, ARTIFACTS.delivery.kind),
      latest(documents, ARTIFACTS.repos.kind),
    );
    const planned = isPlanned(state.state, state.stateReason);
    const change =
      planned && run.backlogId !== null && run.taskId !== null
        ? await this.backlogs.lastDescriptionChange(run.backlogId, run.taskId)
        : null;
    return {
      key: run.key,
      name: runName(run.key, run.prompt),
      title: viewTitle(run, latest(documents, 'requirements')),
      mergeRequests: mergeRequestViews(run.mergeOutcome, latest(documents, ARTIFACTS.mergeRequest.kind), delivery),
      delivery: deliveryViews(latest(documents, ARTIFACTS.delivery.kind)),
      status: shown.status,
      currentStep: run.currentStep,
      updatedAt: run.updatedAt,
      stepStartedAt: run.stepStartedAt,
      ...parent,
      ...(label ? { backlog: label } : {}),
      ...(await dependencyChips(this.dependencies, this.runs, run)),
      brief: briefOf({ run, documents, backlog: label?.name, change }),
      ...(run.startedBy ? { startedBy: run.startedBy } : {}),
      ...(run.mainAtStart ? { mainAtStart: run.mainAtStart } : {}),
      ...(run.ownerSince ? { ownerSince: run.ownerSince } : {}),
      ...(await tasksAndEta(this.taskSources(), run, documents, children, state)),
      ...epicTotal(shown, children, await spendLookup([run, ...children], this.calls), this.clock.now()),
      ...state,
      conversation: conversationView({
        run,
        split: parseSubtasks(latest(documents, SUBTASKS_KIND)).length > 0,
        state: state.state,
        reason: state.stateReason,
        outcome: state.outcome,
        parentKey: parent.parentKey,
        items: open,
        log: readPlanChat(latest(documents, ARTIFACTS.planChat.kind)),
        replying: this.turns?.replying(run.key) ?? false,
        documents,
      }),
      sentence: withSkip(
        sentence(shown, open, documents, stats, maxReturns),
        shown.currentStep,
        latest(documents, 'ci_skip'),
      ),
      metrics: metrics(
        shown,
        stats,
        await loggedUsage(run, this.calls),
        this.live?.peaksOf(run.key) ?? { cpuPeak: 0, memPeak: 0 },
        reportMs,
      ),
      phases: withRestartWait(
        withPlaceChips(
          phases(
            shown,
            stats,
            documents,
            root(this.config),
            loops,
            this.openRounds?.of(run.key),
            checkCommands,
            openRelaunch(relaunches),
            this.serverSteps(),
          ),
          this.gate.agentWait(run.key),
        ),
        run,
      ),
      returns: returns(shown, loops, checkCommands),
      ...(relaunches.length > 0 ? { relaunches } : {}),
      ...(checkCommands.length > 0 ? { checkCommands } : {}),
      items: open,
      paths: run.currentStep === 'commit' ? parsePaths(latest(documents, 'commit') ?? '') : [],
      reason: reason(shown, documents, stats),
      launches: launches.map(launchView),
      projects: storedProjects(
        renderProjects([...storedProjects(run.projects), ...storedProjects(latest(documents, 'pending_repos'))]),
      ),
      workspace: run.workspace === 'removed' ? 'removed' : null,
    };
  }

  /** The task section of the run page: its tasks, ETA and epic total, built as `flow` builds them. */
  async tasks(key: string): Promise<TaskSection> {
    const run = await requireRun(this.runs, key);
    const documents = await this.documents.listDocuments(run.id);
    const children = await this.runs.children(run);
    const { shown, state } = await this.ownState(run, documents);
    return {
      ...(await tasksAndEta(this.taskSources(), run, documents, children, state)),
      ...epicTotal(shown, children, await spendLookup([run, ...children], this.calls), this.clock.now()),
    };
  }

  /** The open items, the run as shown and the state of a run, read the same way for the page and its task section. */
  private async ownState(run: RunEntity, documents: DocumentEntity[]) {
    const pastes = await this.checkouts.listPastes(run.key);
    const open = await this.holds.mark(
      run,
      openItems(
        run,
        documents,
        pastes.map((paste) => paste.url),
      ),
      documents,
    );
    const shown = shownRun(run, (held) => this.pipeline.claimed(held));
    const state = await runState(this.commands, shown, open, parkedConflictIn(documents, run));
    return { open, shown, state };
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
      runs: this.runs,
      visits: this.visits,
      calls: this.calls,
      documents: this.documents,
      flows: this.flows,
      commands: this.commands,
      pipeline: this.pipeline,
      config: this.config,
      clock: this.clock,
      waitLog: this.waitLog,
      etaSummary: this.etaSummary,
    };
  }

  /** The events of a run, oldest first. `after` is a `seq`; `limit` is at most 500. */
  async stepEventPage(key: string, query: { step?: string; after?: string; limit?: string }): Promise<StepEventPage> {
    const run = await requireRun(this.runs, key);
    return this.stepEventLog.page(run.id, eventPaging(query));
  }

  async stepLog(
    key: string,
    step: string,
    attempt: string | null,
    query: { tail?: string; from?: string; command?: string } = {},
  ): Promise<LogRead> {
    const at = attempt || null;
    return query.command === undefined
      ? readStepLog(this.runs, this.visits, this.config, key, step, at, query)
      : readCheckLog(this.runs, this.checkCommands, this.config, key, at, query.command, query);
  }

  async step(key: string, name: string): Promise<StepView> {
    if (isReviewStep(name)) {
      return this.reviewers.step(key, name);
    }
    if (!isStep(name)) {
      throw new BadRequestException(`${name} is unknown`);
    }
    const run = await requireRun(this.runs, key);
    const documents = await this.documents.listDocuments(run.id);
    const runStats = await this.visits.listStats(run.id);
    const stats = runStats.filter((stat) => stat.step === name);
    const exchanges = await this.visits.exchangeLog(stats.map((stat) => stat.id));
    const samples = await this.visits.listSamples(stats.map((stat) => stat.id));
    const kinds = [...(STEP_KINDS[name] ?? []), 'error'];
    const outputs = await outputsOf(this.config, run, runStats, false);
    const visits = storedVisits({ run, name, stats, documents, exchanges, samples, outputs, kinds });
    if (run.status === 'running' && run.currentStep === name) {
      visits.push(this.runningVisit(run, name, stats.at(-1)?.attempt ?? 0, this.live?.samplesOf(run.key, name)));
    }
    const report = name === 'code-review' ? await this.runReport.renderForPage(run) : null;
    return {
      step: name,
      ...(await this.meta(run, name)),
      visits: withReturnNotes(name, visits, documents, this.clock.now()),
      ...(name === 'checks' ? { commands: commandViewsOf(await this.checkCommands.list(run.id)) } : {}),
      checks: name === 'code-review' ? reviewChecks(documents) : [],
      ...(report ? { report } : {}),
    };
  }

  async readHistory(key: string): Promise<HistoryView> {
    return readHistory(
      {
        runs: this.runs,
        documents: this.documents,
        visits: this.visits,
        events: this.events,
        flows: this.flows,
        config: this.config,
      },
      key,
      (run) => this.reviewRunning(run),
    );
  }

  /** The prompt and answer of one launch of a run, read when a person opens it. */
  callTexts(key: string, id: number): Promise<AgentCallTextsView> {
    return readCallTexts(
      { runs: this.runs, visits: this.visits, calls: this.calls, texts: this.callTextRows },
      key,
      id,
    );
  }

  /** True while the code-review step runs, so its reviewers write the run's active attempt. */
  private reviewRunning(run: RunEntity): boolean {
    return (run.status === 'running' || this.pipeline.claimed(run.key)) && run.currentStep === 'code-review';
  }

  private runningVisit(run: RunEntity, name: string, previousAttempt: number, samples?: LiveSample[]): VisitView {
    const now = this.clock.now();
    return liveVisit(run.key, name, root(this.config), run.activeAttempt, previousAttempt, run.updatedAt, now, samples);
  }

  private meta(run: RunEntity, name: string): ReturnType<typeof stepMeta> {
    return stepMeta(this.registry, this.stepEventLog, this.config.env, run, name);
  }
}
