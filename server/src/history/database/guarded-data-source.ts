import type { DataSourceOptions, Migration } from 'typeorm';
import { SystemClock } from '../../core/clock';
import type { Clock } from '../../core/clock';
import { DataSource } from 'typeorm';
import { guardMigration } from './migration-guard';
import type { Dump } from './postgres-dump';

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

  override async runMigrations(options?: Parameters<DataSource['runMigrations']>[0]): Promise<Migration[]> {
    await guardMigration(this, this.data, this.clock.iso(), this.dump);
    return super.runMigrations(options);
  }
}
