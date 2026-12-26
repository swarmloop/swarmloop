import type { MigrationInterface } from 'typeorm';

/** Every install applied the copy from SQLite at v0.19.0. The migration stays, empty, so the migration guard knows the name those installs have applied. */
export class SqliteMove1800600000001 implements MigrationInterface {
  async up(): Promise<void> {
    // Empty on purpose: the copy from SQLite is gone, and every install has applied it.
  }

  async down(): Promise<void> {
    // Empty on purpose: a move cannot be undone.
  }
}
