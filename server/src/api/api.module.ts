import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConnectionCatalogModule } from '../auth/connection-catalog.module';
import { SwarmloopConfigModule } from '../config/config.module';
import { HistoryModule } from '../history/history.module';
import { LiveGateway } from './live.gateway';
import { RunUsageReader } from './run-usage';
import { LiveModule } from '../live/live.module';
import { LogEventReaderModule } from '../agent/stream/log-event-reader.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { RepositoryOrigins } from '../steps/shared/git-work/repository-origins';
import { StoredModels } from '../agent/models/stored-models';
import { ProvidersModule } from '../integrations/providers.module';
import { ReadinessModule } from '../readiness/readiness.module';
import { SandboxModule } from '../sandbox/sandbox.module';
import { CommandsController } from './run-commands/commands.controller';
import { CommandHandlers } from './run-commands/command-handlers';
import { PlanChatController } from './backlogs/plan-chat.controller';
import { UploadsController } from './uploads.controller';
import { RequestOperation } from './request/operation';
import { FilesController } from './files/files.controller';
import { ReportPasses } from './files/report-passes';
import { RunFiles } from './files/run-files';
import { PlanChatService } from './backlogs/plan-chat.service';
import { BacklogChatController } from './backlogs/backlog-chat.controller';
import { BacklogChatService } from './backlogs/backlog-chat.service';
import { BacklogFiguresController } from './backlogs/backlog-figures.controller';
import { BacklogFiguresService } from './backlogs/backlog-figures.service';
import { BacklogsController } from './backlogs/backlogs.controller';
import { CheckoutsController } from './repositories/checkouts.controller';
import { HealthController } from './system/health.controller';
import { ReadinessController } from './system/readiness.controller';
import { RepositoriesController } from './repositories/repositories.controller';
import { RunsController } from './runs.controller';
import { ServerController } from './system/server.controller';
import { SettingsController } from './system/settings.controller';
import { SettingsService } from './system/settings.service';
import { StatsController } from './stats/stats.controller';
import { StatsPush } from './stats/push';
import { StatsReport } from './stats/report';
import { DoneLatelyController } from './done-lately/done-lately.controller';
import { DoneFigures } from './done-lately/done-figures';
import { DoneLatelyService } from './done-lately/done-lately.service';
import { AllTimeFactsService } from './overview/all-time-facts';
import { LivePush } from './overview/live-push';
import { OverviewController } from './overview/overview.controller';
import { OverviewService } from './overview/overview.service';
import { BacklogFacts } from './overview/scopes/backlog-facts';
import { SubtaskClose } from './run-commands/subtask-close';
import { BacklogBriefs } from './backlogs/backlog-briefs';
import { BacklogLive } from './backlogs/backlog-live';
import { BacklogStart } from './backlogs/backlog-start';
import { PlannerRunCommands } from './run-commands/planner-run-commands';
import { RunAnswersService } from './run-commands/run-answers.service';
import { RunCommandsService } from './run-commands/run-commands.service';
import { RunSubtaskCommandsService } from './run-commands/run-subtask-commands.service';
import { RunQueriesService } from './run-queries/run-queries.service';
import { RunListRows } from './run-queries/run-list/rows';
import { RunRebaseService } from './run-commands/run-rebase.service';
import { RemoteListService } from './repositories/remote-list.service';
import { RequestTiming } from './request/timing';

@Module({
  imports: [
    SwarmloopConfigModule.forRoot(),
    HistoryModule,
    AuthModule,
    ConnectionCatalogModule,
    PipelineModule,
    LiveModule,
    LogEventReaderModule,
    ProvidersModule,
    SandboxModule,
    ReadinessModule,
  ],
  controllers: [
    HealthController,
    ServerController,
    ReadinessController,
    RunsController,
    CommandsController,
    PlanChatController,
    UploadsController,
    FilesController,
    BacklogsController,
    BacklogChatController,
    CheckoutsController,
    RepositoriesController,
    StatsController,
    DoneLatelyController,
    OverviewController,
    BacklogFiguresController,
    SettingsController,
  ],
  providers: [
    StoredModels,
    DoneLatelyService,
    DoneFigures,
    AllTimeFactsService,
    OverviewService,
    BacklogFiguresService,
    BacklogFacts,
    LivePush,
    RunQueriesService,
    RunFiles,
    ReportPasses,
    RunListRows,
    RunCommandsService,
    RunAnswersService,
    BacklogStart,
    BacklogBriefs,
    BacklogLive,
    PlannerRunCommands,
    BacklogChatService,
    RunSubtaskCommandsService,
    SubtaskClose,
    RunRebaseService,
    PlanChatService,
    RepositoryOrigins,
    SettingsService,
    CommandHandlers,
    RunUsageReader,
    StatsReport,
    StatsPush,
    LiveGateway,
    RemoteListService,
    RequestTiming,
  ],
})
export class ApiModule implements NestModule {
  /** Every route runs inside an operation, so the server and every test app that boots this module count its queries. */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestOperation).forRoutes('{*path}');
  }
}
