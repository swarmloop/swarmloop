import { Module, type OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { mkdirSync } from 'fs';
import { join } from 'path';
import type { DataSourceOptions } from 'typeorm';
import type { BetterSqlite3ConnectionOptions } from 'typeorm/driver/better-sqlite3/BetterSqlite3ConnectionOptions';
import { AppConfig } from '../config/env/env';
import { resolveRepoRoot } from '../config/env/repo-root';
import { compactAfterLogMigration } from './database/compact-database';
import { assertDataMoved } from './database/data-move-guard';
import { GuardedDataSource } from './database/guarded-data-source';
import { CommandRepository } from './commands/command.repository';
import { CheckCommandRepository } from './commands/check-command.repository';
import { entities } from './entities';
import { migrations } from './migrations';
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
import { FactsRepository } from './stats/facts.repository';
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
import { WalCheckpoint } from './database/wal-checkpoint';
import { RunWaitLog } from './waits/run-wait.log';
import { VisitStartRepository } from './visits/visit-start.repository';
import { AgentCallRepository } from './agent-calls/agent-call.repository';
import { AgentCallTextRepository } from './agent-calls/agent-call-text.repository';
import { OpenItemRules } from './runs/open-item-rules';
import { RunOpenItems } from './runs/run-open-items';
import { OpenItemFacts } from '../steps/shared/questions/open-item-facts';
import { EtaHistoryRepository } from './stats/eta-history.repository';
import { FinalFiguresStore } from './figures/final-figures.store';
import { FinalFiguresBackfill } from './figures/final-figures.backfill';
import { KeptFiguresCatchUp } from './kept-figures/catch-up';
import { LegacyFiles } from './upgrade/legacy-files';
import { StateImport } from './upgrade/state-import';
import { OutputImport } from './upgrade/output-import';
import { RunFilesUpgrade } from './upgrade/run-files-upgrade';

/**
 * In WAL mode with synchronous NORMAL a commit only appends to the WAL, without an fsync, and a committed
 * transaction survives a crash of the process. Checkpoints come rarely (the default of 1000 pages) and from the
 * quiet-moment timer in wal-checkpoint.ts. A copy of the database goes through the backup API, which includes the WAL.
 */
export function configureDatabase(db: { pragma: (statement: string) => unknown }): void {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  // About 256 MiB of page cache per connection (negative means KiB), so the pages a sum walks stay in memory between reads.
  db.pragma('cache_size = -262144');
}

function databaseFile(root: string): string {
  assertDataMoved(root);
  const directory = join(root, 'data');
  mkdirSync(directory, { recursive: true });
  return join(directory, 'swarmloop.sqlite');
}

export function historyDatabaseOptions(root: string): BetterSqlite3ConnectionOptions {
  return {
    type: 'better-sqlite3',
    database: databaseFile(root),
    entities,
    migrations,
    subscribers: [RunReadSubscriber],
    synchronize: false,
    migrationsRun: true,
    logging: false,
    prepareDatabase: configureDatabase,
  };
}

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => historyDatabaseOptions(resolveRepoRoot(config.env.SWARMLOOP_ROOT, __dirname)),
      dataSourceFactory: async (options) => {
        const dataSource = await new GuardedDataSource(options as DataSourceOptions).initialize();
        await compactAfterLogMigration(dataSource);
        return dataSource;
      },
    }),
    TypeOrmModule.forFeature(entities),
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
    FactsRepository,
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
    WalCheckpoint,
    ServerStallRepository,
    SlowRequestRepository,
    RunWaitLog,
    EtaHistoryRepository,
    FinalFiguresStore,
    FinalFiguresBackfill,
    KeptFiguresCatchUp,
    VisitStartRepository,
    AgentCallRepository,
    AgentCallTextRepository,
    RunOpenItems,
    LegacyFiles,
    StateImport,
    OutputImport,
    RunFilesUpgrade,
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
    FactsRepository,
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
    WalCheckpoint,
    ServerStallRepository,
    SlowRequestRepository,
    RunWaitLog,
    EtaHistoryRepository,
    FinalFiguresStore,
    VisitStartRepository,
    AgentCallRepository,
    AgentCallTextRepository,
    RunOpenItems,
    TypeOrmModule,
  ],
})
export class HistoryModule implements OnModuleInit {
  constructor(private readonly upgrade: RunFilesUpgrade) {}

  /** The one-time move of an old installation's files ends here, before any onApplicationBootstrap starts the pipeline or a backfill. */
  async onModuleInit(): Promise<void> {
    await this.upgrade.run();
  }
}
