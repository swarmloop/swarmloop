import { Logger } from '@nestjs/common';
import { DataSource, type MigrationInterface, type QueryRunner } from 'typeorm';
import { sqliteMigrationOptions } from '../migrations/sqlite-options';
import { prepareSqliteCopy, removeSqliteCopy, type FreeSpace } from './sqlite-copy';
import { copyTables, sqliteReader, type TableReader } from './table-copy';

/** What a spec can change about the move: the free space it sees and the reader it takes rows from. */
export interface MoveSeam {
  free?: FreeSpace;
  /** Wraps the reader over the SQLite copy. */
  reader?: (source: TableReader) => TableReader;
}

/**
 * The migration that moves an install's SQLite data into PostgreSQL. It runs in the migration transaction, so a
 * failure leaves neither rows nor a migration record and the next start begins again.
 */
export function sqliteMove(root: string, seam: MoveSeam = {}): new () => MigrationInterface {
  class SqliteMove1800600000001 implements MigrationInterface {
    readonly name = 'SqliteMove1800600000001';

    async up(queryRunner: QueryRunner): Promise<void> {
      try {
        const copy = await prepareSqliteCopy(root, seam.free);
        if (copy === null) {
          return;
        }
        const source = await new DataSource(sqliteMigrationOptions(copy)).initialize();
        try {
          const reader = sqliteReader(source);
          await copyTables(seam.reader ? seam.reader(reader) : reader, queryRunner, new Logger('SqliteMove'));
        } finally {
          await source.destroy();
        }
      } finally {
        await removeSqliteCopy(root);
      }
    }

    async down(): Promise<void> {
      // A move cannot be undone.
    }
  }
  return SqliteMove1800600000001;
}
