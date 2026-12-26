import { Module, type OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mkdirSync } from 'fs';
import { join } from 'path';
import type { DataSourceOptions } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import { AppConfig, type SwarmloopEnv } from '../config/env/env';
import { resolveRepoRoot } from '../config/env/repo-root';
import { assertDataMoved } from './database/startup/data-move-guard';
import { GuardedDataSource } from './database/guarded-data-source';
import { installPostgresTypes } from './database/postgres-types';
import { TextSubscriber } from './database/text-subscriber';
import { CommandRepository } from './commands/command.repository';
import { CheckCommandRepository } from './commands/check-command.repository';
import { entities } from './entities';
import { postgresMigrations } from './migrations/postgres';
import { RunRepository } from './runs/run.repository';
import { SubtaskOrders } from './runs/subtasks/subtask-orders';
import { RunRemoval } from './runs/run-removal';
import { RunDependencyRepository } from './runs/dependencies/run-dependency.repository';
import { RunReadSubscriber } from './runs/run-read';
import { DocumentRepository } from './documents/document.repository';
import { VisitRepository } from './visits/visit.repository';
import { FlowRepository } from './documents/flow.repository';
import { EventRepository } from './documents/event.repository';
import { RemoteListsRepository } from './catalogs/remote-lists.repository';
import { RuntimeModelsRepository } from './catalogs/runtime-models.repository';
import { CheckoutRepository } from './accounts/checkout.repository';
import { StatsRepository } from './stats/stats.repository';
import { KeptNeedsRepository } from './stats/kept-needs.repository';
import { KeptNeedsCommitSubscriber } from './stats/held-needs';
import { FigureReads } from './kept-figures/figure-reads';
import { UnitReads } from './kept-figures/units/unit-reads';
import { QuarterCommitSubscriber } from './kept-figures/quarter-commits';
import { AgentStepRepository } from './visits/agent-step.repository';
import { ServerSettingRepository } from './accounts/server-setting.repository';
import { RetentionSetting } from './accounts/retention-setting';
import { StepEventLog } from './documents/step-event.log';
import { FlakyTestRepository } from './stats/flaky-test.repository';
import { RuntimeCooldownRepository } from './waits/runtime-cooldown.repository';
import { IntegrationSecretRepository } from './accounts/integration-secret.repository';
import { BacklogRepository } from './backlog/backlog.repository';
import { BacklogChatRepository } from './backlog/chat.repository';
import { BacklogSummaryReads } from './backlog/summary-reads';
import { UserSettingRepository } from './accounts/user-setting.repository';
import { ServerStallRepository, SlowRequestRepository } from './waits/server-stall.repository';
import { PlanChatStore } from './backlog/plan-chat.store';
import { AttachmentStore } from './files/attachment-store';
import { RunWaitLog } from './waits/run-wait.log';
import { VisitStartRepository } from './visits/visit-start.repository';
import { AgentCallRepository } from './agent-calls/agent-call.repository';
import { AgentCallTextRepository } from './agent-calls/agent-call-text.repository';
import { CiJobRepository } from './checks-figures/ci-job.repository';
import { ChecksReportRepository } from './checks-figures/checks-report.repository';
import { ChecksReportInputs } from './checks-figures/report-inputs';
import { ChecksBaselineRepository } from './checks-figures/checks-baseline.repository';
import { OpenItemRules } from './runs/open-item-rules';
import { RunOpenItems } from './runs/run-open-items';
import { OpenItemFacts } from '../steps/shared/questions/open-item-facts';
import { EtaHistoryRepository } from './stats/eta-history.repository';
import { FinalFiguresStore } from './figures/final-figures.store';
import { RunEtaStore } from './kept-figures/run-eta.store';
import { FinalFiguresBackfill } from './figures/final-figures.backfill';
import { KeptFiguresCatchUp } from './kept-figures/recount/catch-up';
import { LegacyFiles } from './upgrade/legacy-files';
import { StateImport } from './upgrade/state-import';
import { OutputImport } from './upgrade/output-import';
import { LogEventReaderModule } from '../agent/stream/log-event-reader.module';
import { AttachmentsMove } from './upgrade/attachments-move';
import { RunFilesUpgrade } from './upgrade/run-files-upgrade';

/** The settings of the database connection, as the server's env carries them. */
type DatabaseEnv = Pick<
  SwarmloopEnv,
  'DATABASE_HOST' | 'DATABASE_PORT' | 'DATABASE_NAME' | 'DATABASE_USER' | 'DATABASE_PASSWORD' | 'DATABASE_POOL'
>;

/** The data folder of `root`, made. The start guard runs first: it stops the server while the host's folder still holds the old database. */
function dataFolder(root: string): string {
  assertDataMoved(root);
  const directory = join(root, 'data');
  mkdirSync(directory, { recursive: true });
  return directory;
}

const dataFolders = new WeakMap<object, string>();

/** The data folder of the root that `options` were built for: where the dumps before a migration go. */
export function dataFolderOf(options: object): string {
  const folder = dataFolders.get(options);
  if (!folder) throw new Error('These options were not built by historyDatabaseOptions.');
  return folder;
}

export function historyDatabaseOptions(root: string, env: DatabaseEnv): PostgresConnectionOptions {
  const folder = dataFolder(root);
  installPostgresTypes();
  const options: PostgresConnectionOptions = {
    type: 'postgres',
    host: env.DATABASE_HOST,
    port: env.DATABASE_PORT,
    database: env.DATABASE_NAME,
    username: env.DATABASE_USER,
    password: env.DATABASE_PASSWORD,
    extra: { max: env.DATABASE_POOL },
    entities,
    migrations: postgresMigrations(root),
    subscribers: [RunReadSubscriber, TextSubscriber, QuarterCommitSubscriber, KeptNeedsCommitSubscriber],
    synchronize: false,
    migrationsRun: true,
    logging: false,
  };
  dataFolders.set(options, folder);
  return options;
}

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) =>
        historyDatabaseOptions(resolveRepoRoot(config.env.SWARMLOOP_ROOT, __dirname), config.env),
      dataSourceFactory: (options) =>
        new GuardedDataSource(options as DataSourceOptions, dataFolderOf(options as object)).initialize(),
    }),
    TypeOrmModule.forFeature(entities),
    LogEventReaderModule,
  ],
  providers: [
    RunRepository,
    SubtaskOrders,
    RunRemoval,
    RunDependencyRepository,
    DocumentRepository,
    VisitRepository,
    FlowRepository,
    EventRepository,
    CheckoutRepository,
    RuntimeModelsRepository,
    RemoteListsRepository,
    StepEventLog,
    CommandRepository,
    CheckCommandRepository,
    StatsRepository,
    KeptNeedsRepository,
    FigureReads,
    UnitReads,
    RuntimeCooldownRepository,
    FlakyTestRepository,
    UserSettingRepository,
    ServerSettingRepository,
    RetentionSetting,
    AgentStepRepository,
    IntegrationSecretRepository,
    BacklogRepository,
    BacklogChatRepository,
    BacklogSummaryReads,
    PlanChatStore,
    AttachmentStore,
    ServerStallRepository,
    SlowRequestRepository,
    RunWaitLog,
    EtaHistoryRepository,
    FinalFiguresStore,
    RunEtaStore,
    FinalFiguresBackfill,
    KeptFiguresCatchUp,
    VisitStartRepository,
    AgentCallRepository,
    AgentCallTextRepository,
    CiJobRepository,
    ChecksReportRepository,
    ChecksReportInputs,
    ChecksBaselineRepository,
    RunOpenItems,
    LegacyFiles,
    StateImport,
    OutputImport,
    RunFilesUpgrade,
    AttachmentsMove,
    { provide: OpenItemRules, useClass: OpenItemFacts },
  ],
  exports: [
    RunRepository,
    RunRemoval,
    RunDependencyRepository,
    DocumentRepository,
    VisitRepository,
    FlowRepository,
    EventRepository,
    CheckoutRepository,
    RuntimeModelsRepository,
    RemoteListsRepository,
    StepEventLog,
    CommandRepository,
    CheckCommandRepository,
    StatsRepository,
    KeptNeedsRepository,
    FigureReads,
    UnitReads,
    RuntimeCooldownRepository,
    FlakyTestRepository,
    UserSettingRepository,
    ServerSettingRepository,
    RetentionSetting,
    AgentStepRepository,
    IntegrationSecretRepository,
    BacklogRepository,
    BacklogChatRepository,
    BacklogSummaryReads,
    PlanChatStore,
    AttachmentStore,
    ServerStallRepository,
    SlowRequestRepository,
    RunWaitLog,
    EtaHistoryRepository,
    FinalFiguresStore,
    RunEtaStore,
    VisitStartRepository,
    AgentCallRepository,
    AgentCallTextRepository,
    CiJobRepository,
    ChecksReportRepository,
    ChecksReportInputs,
    ChecksBaselineRepository,
    RunOpenItems,
    TypeOrmModule,
  ],
})
export class HistoryModule implements OnModuleInit {
  constructor(
    private readonly upgrade: RunFilesUpgrade,
    private readonly attachmentsMove: AttachmentsMove,
  ) {}

  /** The one-time move of an old installation's files ends here, before any onApplicationBootstrap starts the pipeline or a backfill. */
  async onModuleInit(): Promise<void> {
    await this.upgrade.run();
    await this.attachmentsMove.run();
  }
}
