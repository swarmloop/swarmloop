import { Module } from '@nestjs/common';
import { RuntimeModelRefresh } from '../agent/models/runtime-model-refresh';
import { StoredModels } from '../agent/models/stored-models';
import { RunStop } from '../agent/run/stop';
import { HaltedRuns } from '../core/errors/halted-runs';
import { HistoryModule } from '../history/history.module';
import { ProvidersModule } from '../integrations/providers.module';
import { SandboxModule } from '../sandbox/sandbox.module';
import { BranchStep } from '../steps/branch/branch.step';
import { CommitStep } from '../steps/commit/commit.step';
import { CommitPublish } from '../steps/commit/publish';
import { GitRefusal } from '../steps/shared/git-work/git-refusal';
import { BranchCheckout } from '../steps/shared/git-work/branch-checkout';
import { CaptureService } from '../environment/screens/capture-service';
import { SCREEN_CAPTURE } from '../steps/shared/screens/screen-capture';
import { RunNames } from '../steps/shared/reports/run-names';
import { RunAuthor } from '../steps/shared/reports/run-author';
import { SubtaskRequestCloser } from '../steps/shared/subtasks/subtask-requests-close';
import { GitRulesWriter } from '../steps/shared/git-work/git-rules-writer';
import { CheckoutService } from '../steps/shared/git-work/checkout.service';
import { RebasedPublisher } from '../steps/shared/publishing/rebased-publisher';
import { MainReruns } from '../steps/shared/ci-outage/main-reruns';
import { RepositoryHost } from '../steps/shared/git-work/repository-host';
import { MergeLanding } from '../steps/shared/publishing/merge-landing';
import { MergedFilesRecord } from '../steps/shared/publishing/merged-files-record';
import { RepositoryOrigins } from '../steps/shared/git-work/repository-origins';
import { RepositoryDocs } from '../steps/shared/subtasks/repository-docs';
import { MergeRequestStep } from '../steps/merge-request/merge-request.step';
import { MergeRequestTemplate } from '../steps/merge-request/template';
import { ImplementChat } from '../steps/shared/visits/implement-chat';
import { MergeRequestLookup } from '../steps/merge-request/lookup';
import { CodeReviewStep } from '../steps/code-review/code-review.step';
import { ChecksStep } from '../steps/checks/checks.step';
import { ImplementImproveStep } from '../steps/implement/improve.step';
import { ImplementStep } from '../steps/implement/implement.step';
import { SplitImplementStep } from '../steps/implement/split-implement.step';
import { SplitMerge } from '../steps/implement/split/merge';
import { SplitRebase } from '../steps/implement/split/rebase';
import { EpicRound } from '../steps/shared/epics/epic-round';
import { EpicTasksMove } from '../steps/shared/epics/epic-tasks-move';
import { EpicPlaces } from '../steps/shared/epics/epic-places';
import { subtaskExports, subtaskProviders } from './subtasks/subtask-providers';
import { EpicPlacePort } from './places/epic-places';
import { PlaceKeeper } from './places/place-keeper';
import { PlaceWakes } from './places/place-wakes';
import { PlanImproveStep } from '../steps/plan-improve/plan-improve.step';
import { PipelineStep } from '../steps/pipeline/pipeline.step';
import { PlanStep } from '../steps/plan/plan.step';
import { PrepareStep } from '../steps/prepare/prepare.step';
import { ProjectAppendService } from '../steps/prepare/project-append.service';
import { RemoteRepositories } from '../steps/prepare/remote-repositories.service';
import { RequirementsStep } from '../steps/requirements/requirements.step';
import { ResearchStep } from '../steps/research/research.step';
import { AgentDoor } from '../steps/shared/agent-start/agent-door';
import { AgentCallRecorder } from '../steps/shared/agent-start/agent-call-recorder';
import { AgentLauncher } from '../steps/shared/agent-start/agent-launcher';
import { LaunchLanguage } from '../steps/shared/prompts/launch-language';
import { CallContexts } from '../steps/shared/agent-start/call-context';
import { FlakyRecorder } from '../steps/shared/reports/flaky-recorder';
import { SpendLimit } from '../steps/shared/limits/spend-limit';
import { TurnInput } from '../steps/shared/visits/turn-input';
import { RunReport } from '../steps/shared/reports/run-report';
import { OpenReviewRounds } from '../steps/shared/review-rounds/open-review-rounds';
import { StaleReview } from '../steps/shared/review-rounds/stale-review';
import { ReportRefresh } from '../steps/shared/reports/report-refresh';
import { LimitFailover } from '../steps/shared/limits/limit-failover';
import { LimitRelease } from '../steps/shared/limits/limit-release';
import { StepKernel } from '../steps/step-kernel';
import { StepRegistry } from '../steps/step.registry';
import { EnvironmentService } from '../environment/environment.service';
import { ProjectServices } from '../environment/services/with-services';
import { DiskGuard } from './housekeeping/disk-guard';
import { Housekeeping } from './housekeeping/housekeeping';
import { RunFolders } from './lifecycle/run-folders';
import { RequirementsCatchUp } from './housekeeping/requirements-catch-up';
import { RunRetention } from './housekeeping/run-retention';
import { WorkspaceGuard } from './lifecycle/workspace-guard';
import { CommandService } from './commands/command.service';
import { MergeWatch } from './merges/merge-watch';
import { Reconciler } from './reconciler/reconciler';
import { StartGate } from './commands/start-gate';
import { RunGuards } from './lifecycle/run-guards';
import { PlannerTurns } from './planner/turns';
import { PlannerOwnTurn } from './planner/own-turn';
import { RunReopen } from './lifecycle/run-reopen';
import { BacklogActions } from './backlog/actions/actions';
import { BacklogActionSupport } from './backlog/actions/action-support';
import { BacklogRequirementActions } from './backlog/actions/requirement-actions';
import { BacklogScopeActions } from './backlog/actions/scope-actions';
import { BacklogTaskActions } from './backlog/actions/task-actions';
import { TaskAttachments } from './backlog/actions/task-attachments';
import { MilestoneDeletes } from './backlog/actions/milestone-deletes';
import { BacklogDeletes } from './backlog/actions/backlog-deletes';
import { MilestoneMoves } from './backlog/actions/milestone-moves';
import { TaskMoves } from './backlog/actions/task-moves';
import { TaskRunSkip } from './backlog/actions/task-run-skip';
import { BacklogQueries } from './backlog/queries';
import { BacklogSummaries } from './backlog/summaries';
import { TaskFigures } from './backlog/task-figures';
import { BacklogEvents } from './backlog/events';
import { ChecksReportBuilder } from './backlog/checks-report/report-builder';
import { ChecksReportPass } from './backlog/checks-report/report-pass';
import { TuningLogs } from './backlog/checks-report/tuning-logs';
import { StopFacts } from './planner/stops/stop-facts';
import { StopHolder } from './planner/stops/stop-holder';
import { HeldTurn } from './planner/stops/held-turn';
import { EpicChanges } from './planner/epic-changes';
import { backlogMainProviders } from './backlog/main/providers';
import { MainImageBuild } from './backlog/main/environment-try';
import { RedMainWait } from './backlog/main/red-main-wait';
import { ServerStallWatch } from './housekeeping/server-stall-watch';
import { BacklogScheduler } from './backlog/scheduling/scheduler';
import { BacklogPassHealth } from './backlog/scheduling/pass-health';
import { EpicFiles } from './backlog/scheduling/epic-files';
import { OneActiveMilestone } from './backlog/scheduling/one-active-milestone';
import { BacklogStartPort } from './backlog/scheduling/start-port';
import { PlannerBacklogCalls } from './backlog/planner/backlog-calls';
import { PlannerRules } from './backlog/planner/rules';
import { PlannerRunPort } from './backlog/planner/run-port';
import { BacklogPlanner } from './backlog/planner/backlog-planner';
import { PlannerTurnActions } from './backlog/planner/actions';
import { LeftQuestions } from './backlog/planner/facts/left-questions';
import { TurnBriefFiles } from './backlog/planner/turns/turn-brief-files';
import { BacklogTurnPrompt } from './backlog/planner/turns/turn-prompt';
import { BacklogTurnRunner } from './backlog/planner/turns/turn-runner';
import { TurnTakes } from './backlog/planner/turns/turn-takes';
import { TurnTies } from './backlog/planner/turns/turn-ties';
import { BacklogTurnState } from './backlog/planner/turns/turn-state';
import { BacklogTurnWorkspace } from './backlog/planner/turns/turn-workspace';
import { EventFacts } from './backlog/planner/facts/event-facts';
import { RunFacts } from './backlog/planner/facts/run-facts';
import { RunReasons } from './backlog/planner/facts/run-reason';
import { StallWatch } from './reconciler/stall-watch';
import { StartWaits } from '../steps/shared/agent-start/start-waits';
import { QuestionHolds } from '../steps/shared/questions/question-holds';
import { QuestionPassOn } from './planner/question-pass-on';
import { AttemptStream } from './lifecycle/attempt-stream';
import { RunSettler } from './lifecycle/run-settler';
import { MessageTurnEntry } from './commands/message-turn-entry';
import { PipelineService } from './pipeline.service';
import { EtaSummary } from './eta-summary';
import { RunEtaKeeper } from './run-eta-keeper';
import { AuthModule } from '../auth/auth.module';
import { RunRebase, RunRebaseEnvironment } from '../steps/run-rebase';
import { TargetMerge } from '../steps/shared/base-moves/target-merge';
import { BeforeChecksMove } from '../steps/shared/base-moves/before-checks';
import { RunMoves } from '../steps/shared/base-moves/run-moves';
import { PlanConversation } from '../steps/shared/planning/plan-conversation';
import { MergeRequestDrafts } from '../steps/merge-request/draft';

@Module({
  imports: [HistoryModule, ProvidersModule, SandboxModule, AuthModule],
  providers: [
    StoredModels,
    RuntimeModelRefresh,
    RequirementsStep,
    PrepareStep,
    ProjectAppendService,
    RemoteRepositories,
    ResearchStep,
    BranchStep,
    CommitStep,
    CommitPublish,
    GitRefusal,
    RebasedPublisher,
    RepositoryOrigins,
    RepositoryDocs,
    RepositoryHost,
    MainReruns,
    MergeLanding,
    MergedFilesRecord,
    CheckoutService,
    BranchCheckout,
    RunNames,
    RunAuthor,
    SubtaskRequestCloser,
    GitRulesWriter,
    WorkspaceGuard,
    RunFolders,
    RunRetention,
    RequirementsCatchUp,
    DiskGuard,
    Housekeeping,
    MergeRequestStep,
    MergeRequestTemplate,
    ImplementChat,
    MergeRequestLookup,
    PipelineStep,
    PlanStep,
    PlanImproveStep,
    ImplementStep,
    SplitImplementStep,
    SplitMerge,
    SplitRebase,
    EpicTasksMove,
    EpicRound,
    ...subtaskProviders,
    PlaceKeeper,
    PlaceWakes,
    EpicPlacePort,
    { provide: EpicPlaces, useExisting: EpicPlacePort },
    ImplementImproveStep,
    ChecksStep,
    CodeReviewStep,
    AgentCallRecorder,
    CallContexts,
    FlakyRecorder,
    AgentLauncher,
    LaunchLanguage,
    AgentDoor,
    SpendLimit,
    TurnInput,
    LimitFailover,
    LimitRelease,
    RunReport,
    OpenReviewRounds,
    StaleReview,
    ReportRefresh,
    StepKernel,
    StepRegistry,
    PipelineService,
    EtaSummary,
    RunEtaKeeper,
    { provide: MessageTurnEntry, useExisting: PipelineService },
    CommandService,
    StartGate,
    RunGuards,
    MergeWatch,
    Reconciler,
    StallWatch,
    StartWaits,
    QuestionHolds,
    QuestionPassOn,
    PlannerTurns,
    HeldTurn,
    EpicChanges,
    PlannerOwnTurn,
    PlanConversation,
    BacklogActionSupport,
    BacklogScopeActions,
    BacklogRequirementActions,
    BacklogTaskActions,
    TaskAttachments,
    TaskMoves,
    MilestoneMoves,
    MilestoneDeletes,
    BacklogDeletes,
    TaskRunSkip,
    BacklogActions,
    BacklogQueries,
    BacklogSummaries,
    TaskFigures,
    BacklogEvents,
    ChecksReportBuilder,
    ChecksReportPass,
    TuningLogs,
    StopFacts,
    StopHolder,
    ...backlogMainProviders,
    OneActiveMilestone,
    EpicFiles,
    BacklogScheduler,
    BacklogPassHealth,
    ServerStallWatch,
    BacklogStartPort,
    PlannerRules,
    PlannerBacklogCalls,
    PlannerRunPort,
    PlannerTurnActions,
    LeftQuestions,
    EventFacts,
    RunFacts,
    RunReasons,
    BacklogTurnState,
    BacklogTurnPrompt,
    TurnBriefFiles,
    BacklogTurnWorkspace,
    BacklogTurnRunner,
    TurnTies,
    TurnTakes,
    BacklogPlanner,
    RunSettler,
    AttemptStream,
    RunRebase,
    RunMoves,
    TargetMerge,
    BeforeChecksMove,
    MergeRequestDrafts,
    RunReopen,
    { provide: RunRebaseEnvironment, useExisting: EnvironmentService },
    { provide: MainImageBuild, useExisting: EnvironmentService },
    EnvironmentService,
    ProjectServices,
    { provide: HaltedRuns, useExisting: RunStop },
    { provide: SCREEN_CAPTURE, useClass: CaptureService },
  ],
  exports: [
    SCREEN_CAPTURE,
    PipelineService,
    RunFolders,
    CommandService,
    StartGate,
    Reconciler,
    PlannerTurns,
    QuestionHolds,
    QuestionPassOn,
    BacklogActions,
    BacklogQueries,
    TaskFigures,
    EtaSummary,
    BacklogScheduler,
    BacklogPassHealth,
    RedMainWait,
    BacklogPlanner,
    BacklogActionSupport,
    BacklogStartPort,
    PlannerRunPort,
    PlannerTurnActions,
    ...subtaskExports,
    EpicTasksMove,
    Housekeeping,
    WorkspaceGuard,
    DiskGuard,
    RunRebase,
    RunMoves,
    PrepareStep,
    ProjectAppendService,
    RemoteRepositories,
    CommitStep,
    RebasedPublisher,
    RepositoryHost,
    TuningLogs,
    MergeLanding,
    MergedFilesRecord,
    HistoryModule,
    EnvironmentService,
    AgentLauncher,
    LaunchLanguage,
    AgentDoor,
    SpendLimit,
    RunReport,
    OpenReviewRounds,
    ReportRefresh,
    StepRegistry,
  ],
})
export class PipelineModule {}
