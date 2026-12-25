import type { DataSourceOptions, Migration } from 'typeorm';
import { SystemClock } from '../../core/clock';
import type { Clock } from '../../core/clock';
import { DataSource } from 'typeorm';
import { installQueryCount } from './query-count';
import { guardMigration } from './startup/migration-guard';
import type { Dump } from './startup/postgres-dump';

/** The only way the history database migrates, for the server and the TypeORM CLI: `runMigrations` is the one door. `data` is the data folder, where the dumps go. */
export class GuardedDataSource extends DataSource {
  constructor(
    options: DataSourceOptions,
    private readonly data: string,
    private readonly clock: Clock = new SystemClock(),
    private readonly dump?: Dump,
  ) {
    super(options);
  }

  /** Opens the database, then counts the queries of every client of its pool: the server, the CLI and the tests all start here. */
  override async initialize(): Promise<this> {
    await super.initialize();
    installQueryCount(this, this.clock);
    return this;
  }

  override async runMigrations(options?: Parameters<DataSource['runMigrations']>[0]): Promise<Migration[]> {
    await guardMigration(this, this.data, this.clock.iso(), this.dump);
    return super.runMigrations(options);
  }
}
