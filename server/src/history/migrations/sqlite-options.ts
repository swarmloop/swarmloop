import type { BetterSqlite3ConnectionOptions } from 'typeorm/driver/better-sqlite3/BetterSqlite3ConnectionOptions';
import { migrations } from './index';

/** The options of a SQLite database at `file`, migrated by the frozen SQLite list and with no entities. */
export function sqliteMigrationOptions(file: string): BetterSqlite3ConnectionOptions {
  return {
    type: 'better-sqlite3',
    database: file,
    entities: [],
    migrations,
    synchronize: false,
    migrationsRun: true,
    logging: false,
  };
}
